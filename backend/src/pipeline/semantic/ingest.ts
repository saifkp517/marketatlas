/**
 * Ingest for semantic projects (projects with buckets). Instead of zone/theme rules, every
 * English GKG headline of the file is embedded (one batch per file, headline only: no URL or
 * tags, the sampler is headline-only) and kept when match.ts puts it in a bucket.
 * Kept rows are saved with their embedding, so dedup/stories do not embed them again.
 */
import { asc, inArray } from 'drizzle-orm';
import { db, schema } from '../../db/client';
import { isLatinTitle, parseLine } from '../classify/classify';
import { articleLocations } from '../fetch/extract';
import type { Article } from '../fetch/extract';
import type { Embedder } from '../stories/embedder';
import { fromSql } from '../stories/vectors';
import {
  matchHeadline,
  prepareBuckets,
  SEMANTIC_CONFIG,
  type BucketHit,
  type PreparedBucket,
} from './match';

const uniq = (xs: Iterable<string>) => [...new Set(xs)].filter(Boolean).sort();

/** Buckets of these projects with their example/negative vectors. Projects without buckets are absent. */
export async function loadBuckets(
  projectIds: string[],
): Promise<Map<string, PreparedBucket[]>> {
  const out = new Map<string, PreparedBucket[]>();
  if (!projectIds.length) return out;
  const bs = await db
    .select()
    .from(schema.projectBucket)
    .where(inArray(schema.projectBucket.projectId, projectIds))
    .orderBy(asc(schema.projectBucket.createdAt));
  if (!bs.length) return out;
  const ex = await db
    .select({
      bucketId: schema.bucketExample.bucketId,
      kind: schema.bucketExample.kind,
      embedding: schema.bucketExample.embedding,
    })
    .from(schema.bucketExample)
    .where(
      inArray(
        schema.bucketExample.bucketId,
        bs.map((b) => b.id),
      ),
    );
  for (const b of bs) {
    const mine = ex.filter((e) => e.bucketId === b.id);
    // drizzle's vector column already returns number[]; fromSql covers a raw string
    const vec = (v: unknown) =>
      typeof v === 'string' ? fromSql(v) : (v as number[]);
    const [p] = prepareBuckets([
      {
        id: b.id,
        keywords: b.keywords,
        threshold: b.threshold,
        examples: mine
          .filter((e) => e.kind === 'example')
          .map((e) => vec(e.embedding)),
        negatives: mine
          .filter((e) => e.kind === 'negative')
          .map((e) => vec(e.embedding)),
      },
    ]);
    const l = out.get(b.projectId);
    if (l) l.push(p);
    else out.set(b.projectId, [p]);
  }
  return out;
}

/** Collects a GKG file's English headlines (same title parsing as the zones path), line by line. */
export class SemanticCollector {
  readonly rows: Article[] = [];
  lines = 0;
  private readonly seen = new Set<string>();

  constructor(
    private readonly projectId: string,
    private readonly fileStamp: string,
  ) {}

  push(line: string): void {
    if (!line) return;
    this.lines++;
    const rec = parseLine(line);
    if (!rec?.gkg_record_id || this.seen.has(rec.gkg_record_id)) return;
    if (rec.translated || !rec.title.trim() || !isLatinTitle(rec.title)) return;
    this.seen.add(rec.gkg_record_id);
    this.rows.push({
      projectId: this.projectId,
      gkgRecordId: rec.gkg_record_id,
      fileStamp: this.fileStamp,
      ts: rec.ts,
      source: rec.source,
      url: rec.url,
      title: rec.title,
      countries: uniq(rec.locations.map((l) => l.cc)),
      places: uniq(rec.locations.map((l) => l.name)),
      locations: articleLocations(rec.locations),
      themes: uniq(rec.themes),
      orgs: uniq(rec.orgs),
      persons: uniq(rec.persons),
      tone: rec.tone,
    });
  }
}

/** Embed many titles; chunks only because the API caps inputs per request. */
export async function embedAll(
  embedder: Embedder,
  titles: string[],
): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < titles.length; i += SEMANTIC_CONFIG.embedBatch)
    out.push(
      ...(await embedder.embed(
        titles.slice(i, i + SEMANTIC_CONFIG.embedBatch),
      )),
    );
  return out;
}

export interface SemanticKept {
  articles: Article[];
  hits: { gkgRecordId: string; hits: BucketHit[] }[];
}

/** Embed the file's headlines and keep the ones that land in a bucket. */
export async function matchFile(
  rows: Article[],
  buckets: PreparedBucket[],
  embedder: Embedder,
): Promise<SemanticKept> {
  const vecs = await embedAll(
    embedder,
    rows.map((r) => r.title),
  );
  const kept: SemanticKept = { articles: [], hits: [] };
  rows.forEach((r, i) => {
    const hits = matchHeadline(r.title, vecs[i], buckets);
    if (!hits.length) return;
    kept.articles.push({ ...r, embedding: vecs[i] });
    kept.hits.push({ gkgRecordId: r.gkgRecordId, hits });
  });
  return kept;
}

/** article_bucket rows for kept articles (first hit = primary). */
export function bucketRows(projectId: string, k: SemanticKept) {
  return k.hits.flatMap(({ gkgRecordId, hits }) =>
    hits.map((h, i) => ({
      projectId,
      gkgRecordId,
      bucketId: h.bucketId,
      sim: h.simPos,
      keywordHit: h.keywordHit,
      primary: i === 0,
    })),
  );
}
