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
import { BadRequestException, Logger } from '@nestjs/common';
import { db, pool, schema } from '../db/client';
import { runClaude } from '../llm/claude-cli';
import { MAX_BACKFILL_DAYS } from '../pipeline/fetch/limits';
import { draftDomainIfMissing } from '../pipeline/labels/domain';
import { bucketThreshold, SEMANTIC_CONFIG } from '../pipeline/semantic/match';
import { embedAll } from '../pipeline/semantic/ingest';
import { defaultEmbedder } from '../pipeline/stories/embedder';
import type { Embedder } from '../pipeline/stories/embedder';

const log = new Logger('SemanticCreate');
const C = SEMANTIC_CONFIG;

export interface IntentOptions {
  backfillDays?: number;
  name?: string;
  /** Called after the project is saved (the fetcher's kick). */
  onCreated?: (projectId: string) => void;
  embedder?: Embedder;
}

export interface IntentSummary {
  projectId: string;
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
  defaultBackfillDays: 7,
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
}

export interface PlannedBucket {
  name: string;
  description: string;
  keywords: string[];
  examples: string[];
  negatives: string[];
}
interface Plan {
  name: string;
  description: string;
  buckets: PlannedBucket[];
}
interface Labeled {
  title: string;
  kind: 'example' | 'negative';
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
  const days = checkSpecDays(opts.backfillDays);
  const p = await write(intent);
  return createProjectFromSpec(
    orgId,
    userId,
    {
      name: opts.name?.trim() || p.name,
      description: p.description || intent,
      backfillDays: days,
      buckets: p.buckets,
    },
    { source: 'web', onCreated: opts.onCreated, embedder: opts.embedder },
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

/**
 * Steps 2-3 for a ready spec: embed every headline, compute each bucket's threshold from them
 * (never taken from the spec), save in one transaction, kick the fetcher.
 */
export async function createProjectFromSpec(
  orgId: string,
  userId: string | null,
  rawSpec: unknown,
  opts: SpecOptions = {},
): Promise<IntentSummary> {
  const p = checkSpec(rawSpec);
  const { name, backfillDays: days } = p;
  const warnings: string[] = [];
  const labeled: Labeled[][] = p.buckets.map((b) => {
    const seen = new Set<string>();
    const keep = (t: string) => {
      const k = t.toLowerCase().replace(/\s+/g, ' ');
      return !seen.has(k) && !!seen.add(k);
    };
    const ex = b.examples.filter(keep);
    const neg = b.negatives.filter(keep);
    if (ex.length < C.examplesMin)
      warnings.push(
        `"${b.name}": only ${ex.length} examples (keywords still match)`,
      );
    if (neg.length < C.negativesMin)
      warnings.push(`"${b.name}": only ${neg.length} negatives`);
    return [
      ...ex.map((title) => ({ title, kind: 'example' as const })),
      ...neg.map((title) => ({ title, kind: 'negative' as const })),
    ];
  });

  // 2. one embedding pass over every kept title
  const all = labeled.flat();
  const vecs = await embedAll(
    opts.embedder ?? defaultEmbedder(),
    all.map((x) => x.title),
  );
  let k = 0;
  const withVec = labeled.map((l) => l.map((x) => ({ ...x, v: vecs[k++] })));
  const thresholds = withVec.map((l) =>
    bucketThreshold(
      l.filter((x) => x.kind === 'example').map((x) => x.v),
      l.filter((x) => x.kind === 'negative').map((x) => x.v),
    ),
  );

  // 3. save
  const projectId = await db.transaction(async (tx) => {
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
    // An empty v1 config keeps code that reads "the current config" working; the fetcher
    // sees the buckets and never builds zone rules for this project.
    await tx.insert(schema.projectConfig).values({
      projectId: proj.id,
      version: 1,
      zones: { zone_groups: {}, zones: {} },
      markets: { buckets: {} },
      createdBy: userId,
    });
    for (let i = 0; i < p.buckets.length; i++) {
      const b = p.buckets[i];
      const [row] = await tx
        .insert(schema.projectBucket)
        .values({
          projectId: proj.id,
          name: b.name,
          description: b.description,
          keywords: b.keywords,
          threshold: thresholds[i],
        })
        .returning({ id: schema.projectBucket.id });
      if (withVec[i].length)
        await tx.insert(schema.bucketExample).values(
          withVec[i].map((x) => ({
            bucketId: row.id,
            kind: x.kind,
            title: x.title,
            embedding: x.v,
            source: opts.source ?? ('user' as const),
          })),
        );
    }
    return proj.id;
  });

  opts.onCreated?.(projectId);
  void draftDomainIfMissing(pool, projectId).catch((e: Error) =>
    log.warn(`project ${projectId}: domain draft failed: ${e.message}`),
  );

  return {
    projectId,
    name,
    buckets: p.buckets.map((b, i) => ({
      name: b.name,
      examples: withVec[i].filter((x) => x.kind === 'example').length,
      negatives: withVec[i].filter((x) => x.kind === 'negative').length,
      threshold: Math.round(thresholds[i] * 1000) / 1000,
      keywords: b.keywords,
    })),
    backfillDays: days,
    warnings,
  };
}
