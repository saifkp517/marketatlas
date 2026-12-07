/**
 * Before a project is saved: what would its buckets keep, and does the workspace already watch this?
 *
 *   sample   8 GKG files spread over the last 24h, their English headlines embedded once and
 *            cached for 30 min (shared by every preview, so tuning a threshold costs no fetch)
 *   preview  the spec's headlines embedded, thresholds computed (or taken from the spec), every
 *            sampled headline matched with the same matchHeadline the fetcher uses. Per bucket:
 *            estimated hits per day, the best hits, the ones that only just made it, the ones
 *            that only just missed
 *   similar  existing projects whose example centroid is close to this spec's
 *
 * Same sampler rules as ingest: headline only, English only (SemanticCollector), no URL/tags.
 */
import { Logger } from '@nestjs/common';
import { pool } from '../db/client';
import {
  gkgUrl,
  LAST_UPDATE_URL,
  parseLastUpdate,
  recentStamps,
} from '../pipeline/fetch/gdelt';
import { openLines } from '../pipeline/fetch/stream';
import { embedAll, SemanticCollector } from '../pipeline/semantic/ingest';
import {
  bucketThreshold,
  matchHeadline,
  prepareBuckets,
} from '../pipeline/semantic/match';
import { defaultEmbedder, type Embedder } from '../pipeline/stories/embedder';
import { dot, fromSql, normalize } from '../pipeline/stories/vectors';
import { checkSpec, type ProjectSpec } from './semantic-create';

const log = new Logger('SpecPreview');

export const PREVIEW_CONFIG = {
  sampleFiles: 8,
  sampleHours: 24,
  cacheMs: 30 * 60_000,
  /** A sampled headline this far under a bucket's threshold counts as a near miss. */
  nearMissBand: 0.08,
  samples: 5,
  /** Example-centroid cosine at which another project counts as the same topic. */
  similarAt: 0.8,
  /** Below this many kept headlines a day, burst and structural-change charts stay thin. */
  thinPerDay: 30,
};
const P = PREVIEW_CONFIG;

interface Sample {
  at: number;
  files: number;
  titles: string[];
  vecs: number[][];
}
let cache: Sample | null = null;
let loading: Promise<Sample> | null = null;

async function loadSample(embedder: Embedder): Promise<Sample> {
  const res = await fetch(LAST_UPDATE_URL);
  if (!res.ok) throw new Error(`lastupdate.txt: HTTP ${res.status}`);
  const latest = parseLastUpdate(await res.text());
  if (!latest) throw new Error('no GKG file in lastupdate.txt');
  const all = recentStamps(latest, P.sampleHours);
  const step = Math.floor(all.length / P.sampleFiles);
  const stamps = Array.from({ length: P.sampleFiles }, (_, i) => all[i * step]);
  const titles: string[] = [];
  let files = 0;
  await Promise.all(
    stamps.map(async (s) => {
      const lines = await openLines(gkgUrl(s)).catch(() => null);
      if (!lines) return;
      const col = new SemanticCollector('preview', s);
      for await (const l of lines) col.push(l);
      titles.push(...col.rows.map((r) => r.title));
      files++;
    }),
  );
  if (!files) throw new Error('could not read any recent GDELT file');
  const vecs = (await embedAll(embedder, titles)).map(normalize);
  log.log(`sample: ${files} files, ${titles.length} English headlines`);
  return { at: Date.now(), files, titles, vecs };
}

export async function recentSample(
  embedder: Embedder = defaultEmbedder(),
): Promise<Sample> {
  if (cache && Date.now() - cache.at < P.cacheMs) return cache;
  loading ??= loadSample(embedder)
    .then((s) => (cache = s))
    .finally(() => (loading = null));
  return loading;
}

export interface SimilarProject {
  projectId: string;
  name: string;
  similarity: number;
  launched: boolean;
}

export interface BucketPreview {
  name: string;
  threshold: number;
  /** The threshold computed from the headlines (what the save uses unless overridden). */
  suggestedThreshold: number;
  perDay: number;
  top: string[];
  borderline: string[];
  nearMisses: string[];
}

export interface SpecPreview {
  sample: { files: number; headlines: number; hours: number };
  perDay: number;
  buckets: BucketPreview[];
  similar: SimilarProject[];
  warnings: string[];
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const centroid = (vs: number[][]) =>
  vs.length
    ? normalize(vs[0].map((_, i) => vs.reduce((s, v) => s + v[i], 0)))
    : null;

/** Embeds the spec's headlines; shared by preview and save. */
export async function embedSpec(spec: ProjectSpec, embedder: Embedder) {
  const titles = spec.buckets.flatMap((b) => [...b.examples, ...b.negatives]);
  const vecs = await embedAll(embedder, titles);
  let k = 0;
  return spec.buckets.map((b) => {
    const ex = b.examples.map(() => vecs[k++]);
    const neg = b.negatives.map(() => vecs[k++]);
    return {
      examples: ex,
      negatives: neg,
      suggested: bucketThreshold(ex, neg),
    };
  });
}

/** Projects in the workspace whose examples sit close to these (skip = the project being edited). */
export async function similarProjects(
  orgId: string,
  examples: number[][],
  skip?: string,
): Promise<SimilarProject[]> {
  const mine = centroid(examples.map(normalize));
  if (!mine) return [];
  const { rows } = await pool.query<{
    id: string;
    name: string;
    launched: boolean;
    embedding: string;
  }>(
    `SELECT p.id, p.name, p.launched_at IS NOT NULL AS launched, e.embedding::text
       FROM project p
       JOIN project_bucket b ON b.project_id = p.id
       JOIN bucket_example e ON e.bucket_id = b.id AND e.kind = 'example'
      WHERE p.organization_id = $1 AND p.archived_at IS NULL
        AND ($2::uuid IS NULL OR p.id <> $2::uuid)`,
    [orgId, skip ?? null],
  );
  const by = new Map<
    string,
    { name: string; launched: boolean; v: number[][] }
  >();
  for (const r of rows) {
    const g = by.get(r.id) ?? { name: r.name, launched: r.launched, v: [] };
    g.v.push(normalize(fromSql(r.embedding)));
    by.set(r.id, g);
  }
  return [...by.entries()]
    .map(([projectId, g]) => ({
      projectId,
      name: g.name,
      launched: g.launched,
      similarity: r3(dot(mine, centroid(g.v)!)),
    }))
    .filter((s) => s.similarity >= P.similarAt)
    .sort((a, b) => b.similarity - a.similarity);
}

/** Dry run of a spec against the last day of GDELT. Nothing is saved. */
export async function previewSpec(
  orgId: string,
  raw: unknown,
  opts: { embedder?: Embedder; skipProjectId?: string } = {},
): Promise<SpecPreview> {
  const spec = checkSpec(raw);
  const embedder = opts.embedder ?? defaultEmbedder();
  const [sample, vecs] = await Promise.all([
    recentSample(embedder),
    embedSpec(spec, embedder),
  ]);
  const thresholds = spec.buckets.map(
    (b, i) => b.threshold ?? vecs[i].suggested,
  );
  const prepared = prepareBuckets(
    spec.buckets.map((b, i) => ({
      id: String(i),
      keywords: b.keywords,
      threshold: thresholds[i],
      examples: vecs[i].examples,
      negatives: vecs[i].negatives,
    })),
  );
  const scale = 96 / sample.files;
  const kept = spec.buckets.map(() => [] as { t: string; s: number }[]);
  const near = spec.buckets.map(() => [] as { t: string; s: number }[]);
  let total = 0;
  sample.titles.forEach((t, j) => {
    const hits = matchHeadline(t, sample.vecs[j], prepared);
    if (hits.length) {
      total++;
      kept[Number(hits[0].bucketId)].push({ t, s: hits[0].simPos });
      return;
    }
    // Not kept: a near miss of the bucket it came closest to.
    let best = -1;
    let bi = -1;
    prepared.forEach((b, i) => {
      const s = Math.max(...b.examples.map((e) => dot(sample.vecs[j], e)));
      if (s > best) [best, bi] = [s, i];
    });
    if (bi >= 0 && best >= thresholds[bi] - P.nearMissBand)
      near[bi].push({ t, s: best });
  });
  const buckets = spec.buckets.map((b, i) => {
    const k = kept[i].sort((a, z) => z.s - a.s);
    return {
      name: b.name,
      threshold: r3(thresholds[i]),
      suggestedThreshold: r3(vecs[i].suggested),
      perDay: Math.round(k.length * scale),
      top: k.slice(0, P.samples).map((x) => x.t),
      borderline: k
        .slice(Math.max(P.samples, k.length - P.samples))
        .reverse()
        .map((x) => x.t),
      nearMisses: near[i]
        .sort((a, z) => z.s - a.s)
        .slice(0, P.samples)
        .map((x) => x.t),
    };
  });
  const perDay = Math.round(total * scale);
  const warnings: string[] = [];
  if (perDay < P.thinPerDay)
    warnings.push(
      `About ${perDay} headlines a day: bursts and structural change need more (≈${P.thinPerDay}+/day). Broaden a bucket or lower a threshold.`,
    );
  for (const b of buckets)
    if (!b.perDay) warnings.push(`"${b.name}" kept nothing in the last day.`);
  const similar = await similarProjects(
    orgId,
    vecs.flatMap((v) => v.examples),
    opts.skipProjectId,
  );
  return {
    sample: {
      files: sample.files,
      headlines: sample.titles.length,
      hours: P.sampleHours,
    },
    perDay,
    buckets,
    similar,
    warnings,
  };
}
