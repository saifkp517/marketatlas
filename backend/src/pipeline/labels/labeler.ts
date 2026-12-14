/**
 * Labels headlines (articles) incident / commentary. Each article gets one model label, once:
 * never relabeled on merge or growth. Human corrections append rows that win.
 * The story label is derived in the story_label_current view (incident if any headline is an
 * incident at confidence >= storyIncidentMin).
 *
 * Exact repeats of a headline in the project (same lower-cased title) reuse the first label
 * instead of another model call.
 */
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { LABEL_CONFIG, LabelConfig } from './config';
import { describe } from './jev';
import type {
  CallTrace,
  ClassifierInput,
  ClassifierOutput,
  DomainDef,
  HeadlineClassifier,
} from './types';

export async function currentDomain(
  pool: Pick<Pool, 'query'>,
  projectId: string,
): Promise<DomainDef | null> {
  const { rows } = await pool.query(
    `SELECT version, domain, incident_def, commentary_def FROM project_domain
      WHERE project_id = $1 ORDER BY version DESC LIMIT 1`,
    [projectId],
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    version: r.version,
    domain: r.domain,
    incidentDef: r.incident_def,
    commentaryDef: r.commentary_def,
  };
}

interface DueArticle {
  gkg_record_id: string;
  title: string;
  places: string[];
  orgs: string[];
  events:
    | {
        r: string | null;
        a1: string | null;
        a2: string | null;
        place: string | null;
      }[]
    | null;
}

/**
 * Unlabeled ORIGINAL headlines of the project, newest first: deduped (stories/dedup.ts) and
 * not a near copy; copies count with their original's label. `storyIds` limits it
 * to those stories (internal page); `relabel` includes already labeled ones (manual relabel).
 */
export async function dueArticles(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  limit: number,
  opts: { storyIds?: string[]; relabel?: boolean } = {},
): Promise<DueArticle[]> {
  const { rows } = await pool.query<DueArticle>(
    `SELECT a.gkg_record_id, a.title, a.places, a.orgs,
            (SELECT json_agg(json_build_object('r', e.event_root_code, 'a1', e.actor1_name,
                                               'a2', e.actor2_name, 'place', e.action_geo_name))
               FROM (SELECT e.* FROM article_event l
                       JOIN gdelt_event e ON e.global_event_id = l.global_event_id
                      WHERE l.project_id = a.project_id AND l.article_id = a.gkg_record_id
                      ORDER BY l.confidence DESC NULLS LAST LIMIT 3) e) AS events
       FROM article a
      WHERE a.project_id = $1 AND a.deduped_at IS NOT NULL AND a.duplicate_of IS NULL
        AND ($3::uuid[] IS NULL OR a.story_id = ANY($3::uuid[]))
        AND ($4 OR NOT EXISTS (SELECT 1 FROM article_label l
                                WHERE l.project_id = a.project_id AND l.gkg_record_id = a.gkg_record_id))
      ORDER BY a.ts DESC, a.gkg_record_id
      LIMIT $2`,
    [projectId, limit, opts.storyIds ?? null, opts.relabel ?? false],
  );
  return rows;
}

export interface LabelStats {
  labeled: number;
  reused: number;
  failed: number;
  lowConfidence: number;
  errors: string[];
}

export async function labelArticles(
  pool: Pick<Pool, 'query'>,
  classifier: HeadlineClassifier,
  projectId: string,
  opts: { limit?: number; storyIds?: string[]; relabel?: boolean } = {},
  cfg: LabelConfig = LABEL_CONFIG,
): Promise<LabelStats> {
  const stats: LabelStats = {
    labeled: 0,
    reused: 0,
    failed: 0,
    lowConfidence: 0,
    errors: [],
  };
  const domain = await currentDomain(pool, projectId);
  if (!domain) return stats;
  const due = await dueArticles(
    pool,
    projectId,
    opts.limit ?? cfg.maxPerRun,
    opts,
  );
  if (!due.length) return stats;

  // one model call per distinct headline: reuse an existing label of the same title, and
  // send each title once
  const key = (t: string) => t.trim().toLowerCase();
  const known = new Map<string, Record<string, unknown>>();
  if (!opts.relabel) {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (lower(trim(a.title))) lower(trim(a.title)) AS k, l.label, l.reason, l.confidence,
              l.source, l.classifier, l.model_version, l.domain_version, l.input_hash
         FROM article_label_current l
         JOIN article a ON a.project_id = l.project_id AND a.gkg_record_id = l.gkg_record_id
        WHERE l.project_id = $1 AND lower(trim(a.title)) = ANY($2::text[]) AND l.source <> 'human'
        ORDER BY lower(trim(a.title)), l.created_at`,
      [projectId, [...new Set(due.map((d) => key(d.title)))]],
    );
    for (const r of rows) known.set(r.k as string, r);
  }
  const fresh = new Map<string, DueArticle[]>();
  for (const d of due) {
    const k = key(d.title);
    if (known.has(k)) {
      const r = known.get(k)!;
      await insert(pool, projectId, d.gkg_record_id, r);
      stats.reused++;
    } else fresh.set(k, [...(fresh.get(k) ?? []), d]);
  }

  const groups = [...fresh.values()];
  for (let i = 0; i < groups.length; i += classifier.batchSize) {
    const batch = groups.slice(i, i + classifier.batchSize);
    const inputs: ClassifierInput[] = batch.map(([d]) => ({
      headline: d.title,
      places: (d.places ?? []).slice(0, 6),
      orgs: (d.orgs ?? []).slice(0, 6),
      events: (d.events ?? []).map((e) => ({
        rootCode: e.r,
        actor1: e.a1,
        actor2: e.a2,
        place: e.place,
        articles: 1,
      })),
      domain,
    }));
    const started = Date.now();
    const outs = await classifier.classify(inputs);
    const ms = Date.now() - started;
    for (let k = 0; k < batch.length; k++)
      await logDecision(
        pool,
        projectId,
        classifier,
        domain,
        batch[k],
        inputs[k],
        outs[k],
        ms,
      );
    for (let k = 0; k < batch.length; k++) {
      const out = outs[k];
      if (out instanceof Error) {
        stats.failed += batch[k].length;
        if (stats.errors.length < 5) stats.errors.push(out.message);
        continue;
      }
      const row = {
        label: out.label,
        reason: out.reason,
        confidence: out.confidence,
        source: 'model',
        classifier: classifier.name,
        model_version: classifier.modelVersion,
        domain_version: domain.version,
        input_hash: createHash('sha256')
          .update(JSON.stringify(inputs[k]))
          .digest('hex'),
      };
      for (const d of batch[k])
        await insert(pool, projectId, d.gkg_record_id, row);
      stats.labeled++;
      stats.reused += batch[k].length - 1;
      if (out.confidence < cfg.storyIncidentMin) stats.lowConfidence++;
    }
    // every item of a whole batch failed: the classifier is probably down, stop
    if (outs.every((o) => o instanceof Error)) break;
  }
  return stats;
}

async function insert(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  gkgRecordId: string,
  r: Record<string, unknown>,
) {
  await pool.query(
    `INSERT INTO article_label (project_id, gkg_record_id, label, reason, confidence, source,
                                classifier, model_version, domain_version, input_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      projectId,
      gkgRecordId,
      r.label,
      r.reason,
      r.confidence,
      r.source,
      r.classifier,
      r.model_version,
      r.domain_version,
      r.input_hash,
    ],
  );
}

/**
 * The decision log (classifier_decision), one row per headline sent. Never throws: a failed
 * log write must not stop labeling.
 */
async function logDecision(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  classifier: HeadlineClassifier,
  domain: DomainDef,
  articles: DueArticle[],
  input: ClassifierInput,
  out: ClassifierOutput | (Error & CallTrace) | undefined,
  ms: number,
) {
  const ok = out && !(out instanceof Error) ? out : null;
  const err: (Error & CallTrace) | null =
    out instanceof Error ? out : out ? null : new Error('no result');
  const trace: CallTrace = ok ?? err ?? {};
  try {
    await pool.query(
      `INSERT INTO classifier_decision (project_id, gkg_record_id, articles, classifier, model_version,
                                        served_model, domain_version, headline, prompt, label, reason,
                                        confidence, reply, error, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        projectId,
        articles[0].gkg_record_id,
        articles.length,
        classifier.name,
        classifier.modelVersion,
        trace.servedModel ?? null,
        domain.version,
        input.headline,
        describe(input),
        ok?.label ?? null,
        ok?.reason ?? null,
        ok?.confidence ?? null,
        trace.reply?.slice(0, 4000) ?? null,
        err?.message.slice(0, 1000) ?? null,
        ms,
      ],
    );
  } catch {
    // the log is best effort
  }
}
