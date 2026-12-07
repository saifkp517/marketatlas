/**
 * Create a semantic project from one plain-English intent. No human tuning:
 *
 *   1. one Sonnet call with web search writes the whole project: 3-8 buckets, each with a
 *      description, keywords, real recent headlines that belong (examples) and close-but-wrong
 *      ones (negatives). No separate search or labeling step.
 *   2. every headline embedded in one go; each bucket's threshold from its own headlines
 *      (match.ts bucketThreshold)
 *   3. one transaction: project (launched, empty zones/markets config v1) + buckets + headlines
 *
 * Steps 2-3 are createProjectFromSpec: an outside agent (workspace MCP gateway) that already knows
 * what the user wants writes the spec itself and skips step 1. intentToProject = write + that.
 * Exported as plain functions so the MCP tools can call them; the HTTP route goes through
 * ProjectsService.createFromIntent, which also kicks the fetcher.
 */
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { db, pool, schema } from '../db/client';
import { runClaude } from '../llm/claude-cli';
import { MAX_BACKFILL_DAYS } from '../pipeline/fetch/limits';
import { SEMANTIC_CONFIG } from '../pipeline/semantic/match';
import { defaultEmbedder } from '../pipeline/stories/embedder';
import type { Embedder } from '../pipeline/stories/embedder';
import { ensureDomain } from './project-domain-step';
import {
  embedSpec,
  similarProjects,
  type SimilarProject,
} from './spec-preview';

const C = SEMANTIC_CONFIG;

export interface IntentOptions {
  backfillDays?: number;
  name?: string;
  /** Called after the project is saved (the fetcher's kick). */
  onCreated?: (projectId: string) => void;
  embedder?: Embedder;
  allowSimilar?: boolean;
}

export interface IntentSummary {
  projectId: string;
  /** created: a new project; launched: a saved draft went live; updated: an edit. */
  action: 'created' | 'launched' | 'updated';
  name: string;
  buckets: {
    name: string;
    examples: number;
    negatives: number;
    threshold: number;
    keywords: string[];
  }[];
  backfillDays: number;
  warnings: string[];
}

/** Caps on a spec someone else wrote (the agent's own write() output is capped the same way). */
export const SPEC_LIMITS = {
  bucketsMin: 1,
  bucketsMax: C.bucketsMax,
  /** A bucket needs this many examples, or at least one keyword. */
  examplesForNoKeywords: 3,
  nameChars: 80,
  descriptionChars: 500,
  headlineChars: 300,
  keywordChars: 60,
  keywords: 12,
  examples: C.examplesMax,
  negatives: C.negativesMax,
  /** 14 days for the weekday factor of observed-vs-expected, plus one day of margin. */
  defaultBackfillDays: 15,
  thresholdMin: 0.3,
  thresholdMax: 0.95,
};

export interface ProjectSpec {
  name: string;
  description?: string;
  backfillDays?: number;
  buckets: PlannedBucket[];
}

export interface SpecOptions {
  /** Where the headlines came from: 'web' (our own write step) or 'user' (an outside agent). */
  source?: 'web' | 'user';
  onCreated?: (projectId: string) => void;
  embedder?: Embedder;
  /** Save into this project: launch it if it is a draft, otherwise edit its buckets. */
  projectId?: string;
  /** Skip the "the workspace already watches this" check (the user saw it and went ahead). */
  allowSimilar?: boolean;
  /** Edit only: forget which GDELT files were processed, so the whole window is matched again. */
  refetch?: boolean;
}

export interface PlannedBucket {
  name: string;
  description: string;
  keywords: string[];
  examples: string[];
  negatives: string[];
  /** Set by hand; otherwise computed from the headlines (bucketThreshold). */
  threshold?: number;
}
interface Plan {
  name: string;
  description: string;
  buckets: PlannedBucket[];
}

function json<T>(text: string, open = '{', close = '}'): T {
  const a = text.indexOf(open);
  const b = text.lastIndexOf(close);
  if (a < 0 || b < a) throw new Error('reply had no JSON');
  return JSON.parse(text.slice(a, b + 1)) as T;
}

const strs = (v: unknown, max: number) =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === 'string' && !!x.trim())
        .map((x) => x.trim())
        .slice(0, max)
    : [];

// ---------------------------------------------------------------- 1. write the project
const WRITE_SYSTEM = `You set up news-monitoring projects. A project watches English news headlines
and keeps the ones that are about one of its buckets (distinct sub-topics).
Use web search to find REAL recent headlines (copy titles exactly as published; never invent one).
Split the user's intent into ${C.bucketsMin}-${C.bucketsMax} buckets. For each bucket give:
- description: what headlines belong here
- keywords: 3-8 distinctive words or short phrases that almost only appear in on-topic headlines
- examples: ${C.examplesMin}-${C.examplesMax} real headlines that clearly belong
- negatives: ${C.negativesMin}-${C.negativesMax} real headlines that look close (same words or area) but do NOT belong
Reply with JSON only, no prose:
{"name": "short project name", "description": "one sentence",
 "buckets": [{"name": "...", "description": "...", "keywords": [...], "examples": [...], "negatives": [...]}]}`;

/** Sonnet with web search writes a spec from one intent. Nothing is saved. */
export async function draftSpec(
  intent: string,
  backfillDays?: number,
): Promise<ProjectSpec & { backfillDays: number }> {
  intent = intent?.trim() ?? '';
  if (!intent)
    throw new BadRequestException({ message: 'intent is required.' });
  const p = await write(intent);
  return {
    name: p.name,
    description: p.description || intent.slice(0, 500),
    backfillDays: checkSpecDays(backfillDays),
    buckets: p.buckets,
  };
}

async function write(intent: string): Promise<Plan> {
  const r = await runClaude({
    model: C.intentModel,
    system: WRITE_SYSTEM,
    prompt: intent,
    tools: ['WebSearch'],
    timeoutMs: C.intentTimeoutMs,
  });
  const p = json<Partial<Plan>>(r.text);
  const buckets = (Array.isArray(p.buckets) ? p.buckets : [])
    .map((b: Partial<PlannedBucket>) => ({
      name: String(b.name ?? '').trim(),
      description: String(b.description ?? '').trim(),
      keywords: strs(b.keywords, 8),
      examples: strs(b.examples, C.examplesMax),
      negatives: strs(b.negatives, C.negativesMax),
    }))
    .filter((b) => b.name && (b.examples.length || b.keywords.length))
    .slice(0, C.bucketsMax);
  if (!buckets.length) throw new Error('the model returned no buckets');
  return {
    name: String(p.name ?? '').trim() || intent.slice(0, 60),
    description: String(p.description ?? '').trim(),
    buckets,
  };
}

// ---------------------------------------------------------------- main
export async function intentToProject(
  orgId: string,
  userId: string | null,
  intent: string,
  opts: IntentOptions = {},
): Promise<IntentSummary> {
  intent = intent?.trim() ?? '';
  if (!intent)
    throw new BadRequestException({ message: 'intent is required.' });
  const p = await draftSpec(intent, opts.backfillDays);
  return createProjectFromSpec(
    orgId,
    userId,
    { ...p, name: opts.name?.trim() || p.name },
    {
      source: 'web',
      onCreated: opts.onCreated,
      embedder: opts.embedder,
      allowSimilar: opts.allowSimilar,
    },
  );
}

function checkSpecDays(d: unknown): number {
  if (d === undefined || d === null) return SPEC_LIMITS.defaultBackfillDays;
  if (
    !Number.isInteger(d) ||
    (d as number) < 1 ||
    (d as number) > MAX_BACKFILL_DAYS
  )
    throw new BadRequestException({
      message: `backfillDays must be a whole number from 1 to ${MAX_BACKFILL_DAYS}.`,
    });
  return d as number;
}

const capStr = (v: unknown, max: number) =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';
const capList = (v: unknown, n: number, chars: number) =>
  strs(v, n).map((x) => x.slice(0, chars));

/**
 * Checks a spec (it may come from any model, so nothing in it is trusted: lengths capped, counts
 * bounded) and returns it cleaned. Throws 400 with every problem at once, so an agent can fix
 * them in one retry.
 */
export function checkSpec(
  raw: unknown,
): ProjectSpec & { backfillDays: number } {
  const L = SPEC_LIMITS;
  const r = (raw ?? {}) as Record<string, unknown>;
  const errors: string[] = [];
  const name = capStr(r.name, L.nameChars);
  if (!name) errors.push('name is required');
  const rawBuckets = Array.isArray(r.buckets) ? r.buckets : [];
  if (rawBuckets.length < L.bucketsMin || rawBuckets.length > L.bucketsMax)
    errors.push(
      `buckets: ${L.bucketsMin}-${L.bucketsMax} needed (got ${rawBuckets.length})`,
    );
  const buckets = rawBuckets.slice(0, L.bucketsMax).map((x, i) => {
    const b = (x ?? {}) as Record<string, unknown>;
    const out: PlannedBucket = {
      name: capStr(b.name, L.nameChars),
      description: capStr(b.description, L.descriptionChars),
      keywords: capList(b.keywords, L.keywords, L.keywordChars),
      examples: capList(b.examples, L.examples, L.headlineChars),
      negatives: capList(b.negatives, L.negatives, L.headlineChars),
    };
    if (b.threshold !== undefined && b.threshold !== null) {
      const t = Number(b.threshold);
      if (Number.isFinite(t))
        out.threshold = Math.min(L.thresholdMax, Math.max(L.thresholdMin, t));
    }
    const tag = `buckets[${i}]${out.name ? ` "${out.name}"` : ''}`;
    if (!out.name) errors.push(`${tag}: name is required`);
    if (!out.description) errors.push(`${tag}: description is required`);
    if (out.examples.length < L.examplesForNoKeywords && !out.keywords.length)
      errors.push(
        `${tag}: needs >= ${L.examplesForNoKeywords} examples or >= 1 keyword`,
      );
    return out;
  });
  const names = buckets.map((b) => b.name.toLowerCase()).filter(Boolean);
  if (new Set(names).size !== names.length)
    errors.push('bucket names must be different');
  let backfillDays = L.defaultBackfillDays;
  try {
    backfillDays = checkSpecDays(r.backfillDays);
  } catch (e) {
    errors.push((e as BadRequestException).message);
  }
  if (errors.length)
    throw new BadRequestException({
      message: `Invalid spec: ${errors.join('; ')}.`,
    });
  return {
    name,
    description: capStr(r.description, L.descriptionChars),
    backfillDays,
    buckets,
  };
}

/** Drop repeated headlines inside each bucket (case and spacing ignored). */
function dedupeSpec(p: ProjectSpec, warnings: string[]): ProjectSpec {
  return {
    ...p,
    buckets: p.buckets.map((b) => {
      const seen = new Set<string>();
      const keep = (t: string) => {
        const k = t.toLowerCase().replace(/\s+/g, ' ');
        return !seen.has(k) && !!seen.add(k);
      };
      const examples = b.examples.filter(keep);
      const negatives = b.negatives.filter(keep);
      if (examples.length < C.examplesMin)
        warnings.push(
          `"${b.name}": only ${examples.length} examples (keywords still match)`,
        );
      if (negatives.length < C.negativesMin)
        warnings.push(`"${b.name}": only ${negatives.length} negatives`);
      return { ...b, examples, negatives };
    }),
  };
}

/**
 * Save a ready spec: embed every headline, thresholds from them unless set by hand, and in one
 * transaction either create a launched project, launch a saved draft (opts.projectId, not yet
 * launched) or edit a running one (opts.projectId, launched: buckets matched by name are
 * updated, new ones added, missing ones removed). Refuses with 409 + the matches when the
 * workspace already has a project this close, unless opts.allowSimilar. Then the domain step
 * runs in the background, tracked in project.setup (project-domain-step.ts).
 */
export async function createProjectFromSpec(
  orgId: string,
  userId: string | null,
  rawSpec: unknown,
  opts: SpecOptions = {},
): Promise<IntentSummary> {
  const warnings: string[] = [];
  const checked = checkSpec(rawSpec);
  const p = dedupeSpec(checked, warnings);
  const { name, backfillDays: days } = checked;
  const vecs = await embedSpec(p, opts.embedder ?? defaultEmbedder());
  const thresholds = p.buckets.map((b, i) => b.threshold ?? vecs[i].suggested);

  if (!opts.allowSimilar) {
    const similar = await similarProjects(
      orgId,
      vecs.flatMap((v) => v.examples),
      opts.projectId,
    );
    if (similar.length) throw similarConflict(similar);
  }

  let existing: typeof schema.project.$inferSelect | undefined;
  if (opts.projectId) {
    [existing] = await db
      .select()
      .from(schema.project)
      .where(
        and(
          eq(schema.project.id, opts.projectId),
          eq(schema.project.organizationId, orgId),
        ),
      );
    if (!existing)
      throw new NotFoundException({ message: 'Project not found.' });
  }
  const action: IntentSummary['action'] = !existing
    ? 'created'
    : existing.launchedAt
      ? 'updated'
      : 'launched';

  const examplesOf = (i: number, bucketId: string) => [
    ...p.buckets[i].examples.map((title, j) => ({
      bucketId,
      kind: 'example' as const,
      title,
      embedding: vecs[i].examples[j],
      source: opts.source ?? ('user' as const),
    })),
    ...p.buckets[i].negatives.map((title, j) => ({
      bucketId,
      kind: 'negative' as const,
      title,
      embedding: vecs[i].negatives[j],
      source: opts.source ?? ('user' as const),
    })),
  ];

  const projectId = await db.transaction(async (tx) => {
    let id: string;
    const old = new Map<string, string>();
    if (action === 'created') {
      const [proj] = await tx
        .insert(schema.project)
        .values({
          organizationId: orgId,
          name,
          description: p.description || null,
          backfillDays: days,
          launchedAt: new Date(),
          createdBy: userId,
        })
        .returning();
      id = proj.id;
    } else {
      id = existing!.id;
      await tx
        .update(schema.project)
        .set({
          name,
          description: p.description || null,
          backfillDays: days,
          ...(action === 'launched'
            ? { launchedAt: new Date(), draft: null }
            : {}),
        })
        .where(eq(schema.project.id, id));
      const rows = await tx
        .select({
          id: schema.projectBucket.id,
          name: schema.projectBucket.name,
        })
        .from(schema.projectBucket)
        .where(eq(schema.projectBucket.projectId, id));
      for (const r of rows) old.set(r.name.toLowerCase(), r.id);
    }
    if (action !== 'updated') {
      // An empty v1 config keeps code that reads "the current config" working; the fetcher
      // sees the buckets and never builds zone rules for this project.
      await tx
        .insert(schema.projectConfig)
        .values({
          projectId: id,
          version: 1,
          zones: { zone_groups: {}, zones: {} },
          markets: { buckets: {} },
          createdBy: userId,
        })
        .onConflictDoNothing();
    }
    const kept = new Set<string>();
    for (let i = 0; i < p.buckets.length; i++) {
      const b = p.buckets[i];
      const values = {
        name: b.name,
        description: b.description,
        keywords: b.keywords,
        threshold: thresholds[i],
      };
      let bucketId = old.get(b.name.toLowerCase());
      if (bucketId) {
        await tx
          .update(schema.projectBucket)
          .set(values)
          .where(eq(schema.projectBucket.id, bucketId));
        await tx
          .delete(schema.bucketExample)
          .where(eq(schema.bucketExample.bucketId, bucketId));
      } else {
        [{ id: bucketId }] = await tx
          .insert(schema.projectBucket)
          .values({ projectId: id, ...values })
          .returning({ id: schema.projectBucket.id });
      }
      kept.add(bucketId);
      const ex = examplesOf(i, bucketId);
      if (ex.length) await tx.insert(schema.bucketExample).values(ex);
    }
    const gone = [...old.values()].filter((b) => !kept.has(b));
    if (gone.length)
      await tx
        .delete(schema.projectBucket)
        .where(inArray(schema.projectBucket.id, gone));
    if (action === 'updated' && opts.refetch)
      await tx
        .delete(schema.ingestLog)
        .where(eq(schema.ingestLog.projectId, id));
    return id;
  });

  opts.onCreated?.(projectId);
  void ensureDomain(pool, projectId);

  return {
    projectId,
    action,
    name,
    buckets: p.buckets.map((b, i) => ({
      name: b.name,
      examples: b.examples.length,
      negatives: b.negatives.length,
      threshold: Math.round(thresholds[i] * 1000) / 1000,
      keywords: b.keywords,
    })),
    backfillDays: days,
    warnings,
  };
}

export function similarConflict(similar: SimilarProject[]) {
  return new ConflictException({
    message: `This looks like ${similar
      .map((s) => `"${s.name}"`)
      .join(', ')}. Edit that project instead, or confirm a new one.`,
    similar,
  });
}

/** A project's current spec, for the edit dialog (a draft: its saved spec). */
export async function getProjectSpec(
  orgId: string,
  projectId: string,
): Promise<ProjectSpec & { backfillDays: number; launched: boolean }> {
  const [proj] = await db
    .select()
    .from(schema.project)
    .where(
      and(
        eq(schema.project.id, projectId),
        eq(schema.project.organizationId, orgId),
      ),
    );
  if (!proj) throw new NotFoundException({ message: 'Project not found.' });
  const draft = (proj.draft as { semantic?: ProjectSpec } | null)?.semantic;
  if (!proj.launchedAt && draft)
    return {
      ...draft,
      backfillDays: draft.backfillDays ?? proj.backfillDays,
      launched: false,
    };
  const { rows } = await pool.query<{
    id: string;
    name: string;
    description: string | null;
    keywords: string[];
    threshold: number;
    kind: 'example' | 'negative' | null;
    title: string | null;
  }>(
    `SELECT b.id, b.name, b.description, b.keywords, b.threshold, e.kind, e.title
       FROM project_bucket b LEFT JOIN bucket_example e ON e.bucket_id = b.id
      WHERE b.project_id = $1 ORDER BY b.created_at, e.created_at`,
    [projectId],
  );
  const by = new Map<string, PlannedBucket>();
  for (const r of rows) {
    const b = by.get(r.id) ?? {
      name: r.name,
      description: r.description ?? '',
      keywords: r.keywords,
      examples: [],
      negatives: [],
      threshold: Math.round(r.threshold * 1000) / 1000,
    };
    if (r.kind === 'example' && r.title) b.examples.push(r.title);
    if (r.kind === 'negative' && r.title) b.negatives.push(r.title);
    by.set(r.id, b);
  }
  return {
    name: proj.name,
    description: proj.description ?? '',
    backfillDays: proj.backfillDays,
    buckets: [...by.values()],
    launched: !!proj.launchedAt,
  };
}

/** Save a spec as an unlaunched draft (the agent's path; launching is a separate step). */
export async function saveSpecDraft(
  orgId: string,
  userId: string | null,
  rawSpec: unknown,
): Promise<string> {
  const p = checkSpec(rawSpec);
  const [row] = await db
    .insert(schema.project)
    .values({
      organizationId: orgId,
      name: p.name,
      description: p.description || null,
      backfillDays: p.backfillDays,
      draft: { semantic: p },
      createdBy: userId,
    })
    .returning({ id: schema.project.id });
  return row.id;
}
