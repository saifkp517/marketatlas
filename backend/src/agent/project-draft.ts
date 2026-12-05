/**
 * New projects through the agent, in two moves the user sees:
 *   1. draft: a strong model writes the project's config (zones and market buckets, the shape
 *      the classifier reads) from what the user asked for, with the Hormuz config (backend/config)
 *      as the worked example. The config must build classifier rules (buildRules), else it is sent
 *      back once with the error. It is saved as an unlaunched draft project: nothing is fetched.
 *   2. launch: only after the user confirmed in a later message (the gate is in kitchen.ts).
 *      Saves the draft as config v1 and marks the project launched; the fetch loop picks up
 *      launched projects on its own tick.
 * The steward never writes config itself; this module never launches without being asked to.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Pool } from 'pg';
import { parse as parseYaml } from 'yaml';
import { runClaude } from '../llm/claude-cli';
import { buildRules, MarketsConfig, ZonesConfig } from '../pipeline/classify/classify';
import { MAX_BACKFILL_DAYS } from '../pipeline/fetch/limits';
import type { Llm } from '../pipeline/agent/validate';

type Q = Pick<Pool, 'query'>;

export interface ProjectSpec {
  name: string;
  description?: string;
  /** Where: places, seas, countries, in the user's words. */
  region: string;
  /** What to watch: events, actors, markets, in the user's words. */
  topics: string;
  /** Days of GDELT history to fill in when launched (asked of the user). */
  backfillDays: number;
}

export interface DraftConfig {
  zones: ZonesConfig;
  markets: MarketsConfig;
}

export const PROJECT_DRAFT_CONFIG = {
  model: 'claude-sonnet-5-5',
  timeoutMs: 300_000,
};

/** Checks a spec from the model's tool call; throws a message the model can act on. */
export function checkSpec(a: Record<string, unknown>): ProjectSpec {
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
  const name = str('name');
  const region = str('region');
  const topics = str('topics');
  if (!name) throw new Error('name is required');
  if (!region) throw new Error('region is required: ask the user where to watch');
  if (!topics) throw new Error('topics is required: ask the user what to watch for');
  const days = Number(a.backfillDays);
  if (a.backfillDays === undefined || a.backfillDays === null || a.backfillDays === '')
    throw new Error('backfillDays is required: ask the user how many days of history to fetch');
  if (!Number.isInteger(days) || days < 1 || days > MAX_BACKFILL_DAYS)
    throw new Error(`backfillDays must be a whole number from 1 to ${MAX_BACKFILL_DAYS}`);
  return { name, description: str('description') || undefined, region, topics, backfillDays: days };
}

const SYSTEM = `You write the configuration of a news-monitoring project that reads GDELT (GKG) articles.
Reply with exactly one JSON object {"zones": {...}, "markets": {...}} and nothing else.

zones (where): {
  "zone_groups": {"<group>": ["<zone id>", ...]},          every zone must be in a group
  "zones": {"<zone id>": {"names": [place names as GDELT writes them], "circle": {"lat": .., "lon": .., "radius_km": ..}, "feature_ids": []}},
  "prefilter_country_codes": [FIPS 10-4 country codes GDELT uses, e.g. IR, AE, MU (Oman), TC (UAE)],
  "coord_location_types": [3, 4],
  "coord_exclude_places": [big cities inside the circles that would flood the project with unrelated news],
  "coord_exclude_adm1": [ADM1 codes to exclude, optional]
}
markets (what): {"buckets": {"<bucket>": {"orgs": [...], "themes": [GDELT GKG theme codes], "keywords": [lowercase words and inflections]}}}
Use 1 to 4 buckets named for what they track (e.g. risk, shipping, energy). Themes must be real GDELT GKG theme codes.
Follow the worked example's structure and level of detail. Coordinates in decimal degrees.`;

/** The model's first complete JSON object, or null. */
function firstJson(text: string): any {
  const from = text.indexOf('{');
  const to = text.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return null;
  }
}

function problemOf(c: any): string | null {
  if (!c || typeof c !== 'object' || !c.zones || !c.markets) return 'the reply must be one JSON object with "zones" and "markets"';
  try {
    buildRules(c.zones as ZonesConfig, c.markets as MarketsConfig);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Writes and checks a config for the spec (two model calls at most). */
export async function draftConfig(
  spec: ProjectSpec,
  example: DraftConfig | null,
  o: { llm?: Llm; model?: string; signal?: AbortSignal } = {},
): Promise<{ config: DraftConfig; usage: Record<string, number> }> {
  const llm = o.llm ?? runClaude;
  const model = o.model ?? PROJECT_DRAFT_CONFIG.model;
  const usage: Record<string, number> = {};
  const prompt = [
    example ? `WORKED EXAMPLE (another project's config, Strait of Hormuz shipping):\n${JSON.stringify(example)}\n` : '',
    'NEW PROJECT',
    `name: ${spec.name}`,
    spec.description ? `description: ${spec.description}` : '',
    `region: ${spec.region}`,
    `topics: ${spec.topics}`,
  ]
    .filter(Boolean)
    .join('\n');
  let p = prompt;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (o.signal?.aborted) throw new Error('cancelled');
    const r = await llm({ model, system: SYSTEM, prompt: p, timeoutMs: PROJECT_DRAFT_CONFIG.timeoutMs });
    for (const [k, v] of Object.entries(r.usage ?? {})) usage[k] = (usage[k] ?? 0) + v;
    const c = firstJson(r.text);
    const problem = problemOf(c);
    if (!problem) return { config: { zones: c.zones, markets: c.markets }, usage };
    if (attempt === 2) throw new Error(`the drafted config is invalid: ${problem}`);
    p = `${prompt}\n\nYOUR PREVIOUS REPLY:\n${r.text.slice(0, 20_000)}\n\nIt is invalid: ${problem}\nReply again with the corrected JSON object only.`;
  }
  throw new Error('unreachable');
}

/** The worked example for a new project: the Hormuz config of backend/config (zones.yaml,
 * markets.yaml), so drafting needs no existing project. Null when the files are not found. */
export function templateConfig(): DraftConfig | null {
  const dir = [join(process.cwd(), 'config'), join(__dirname, '../../config'), join(__dirname, '../../../config')].find((d) =>
    existsSync(join(d, 'zones.yaml')),
  );
  if (!dir) return null;
  const read = (f: string) => parseYaml(readFileSync(join(dir, f), 'utf8'), { version: '1.1' });
  return { zones: read('zones.yaml') as ZonesConfig, markets: read('markets.yaml') as MarketsConfig };
}

/** Saves an unlaunched draft project in the workspace. */
export async function saveDraftProject(
  db: Q,
  a: { organizationId: string; createdBy: string | null; spec: ProjectSpec; config: DraftConfig },
): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO project (organization_id, name, description, draft, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      a.organizationId,
      a.spec.name,
      a.spec.description ?? null,
      JSON.stringify({ ...a.config, backfillDays: a.spec.backfillDays }),
      a.createdBy,
    ],
  );
  return rows[0].id;
}

/** A plain-text summary of a draft, written by code, for the steward to show. */
export function summarize(projectId: string, spec: ProjectSpec, c: DraftConfig): string {
  const zones = Object.entries(c.zones.zones ?? {}).map(([id, z]) => {
    const where = z.circle ? ` (circle ${z.circle.lat}, ${z.circle.lon}, ${z.circle.radius_km} km)` : '';
    return `  - ${id}${where}: ${(z.names ?? []).slice(0, 8).join(', ')}${(z.names?.length ?? 0) > 8 ? ', …' : ''}`;
  });
  const buckets = Object.entries(c.markets.buckets ?? {}).map(
    ([b, x]) =>
      `  - ${b}: ${x.orgs?.length ?? 0} organisations, ${x.themes?.length ?? 0} GDELT themes, ${x.keywords?.length ?? 0} keywords` +
      (x.keywords?.length ? ` (e.g. ${x.keywords.slice(0, 6).join(', ')})` : ''),
  );
  return [
    `DRAFT PROJECT "${spec.name}" (id ${projectId}), not launched, nothing fetched yet.`,
    `Backfill on launch: ${spec.backfillDays} days of history.`,
    'Zones:',
    ...zones,
    `Countries prefiltered: ${(c.zones.prefilter_country_codes ?? []).join(', ') || 'none'}`,
    'Buckets:',
    ...buckets,
    'It can be edited in the project editor before launch.',
  ].join('\n');
}

/** Draft -> config v1, launched, in one statement. Throws when the project is not an
 * unlaunched draft with a valid config. */
export async function launchDraft(db: Q, projectId: string, userId: string | null): Promise<void> {
  const { rows } = await db.query(`SELECT draft, launched_at FROM project WHERE id = $1`, [projectId]);
  if (!rows[0]) throw new Error('no such project');
  if (rows[0].launched_at) throw new Error('the project is already launched');
  const d = rows[0].draft ?? {};
  const problem = problemOf(d);
  if (problem) throw new Error(`the draft is not a valid config: ${problem}`);
  const days = Number(d.backfillDays);
  const { rowCount } = await db.query(
    `WITH u AS (
       UPDATE project SET launched_at = now(), backfill_days = coalesce($5, backfill_days)
        WHERE id = $1 AND launched_at IS NULL RETURNING id)
     INSERT INTO project_config (project_id, version, zones, markets, created_by)
     SELECT id, 1, $2, $3, $4 FROM u`,
    [
      projectId,
      JSON.stringify(d.zones),
      JSON.stringify(d.markets),
      userId,
      Number.isInteger(days) && days >= 1 && days <= MAX_BACKFILL_DAYS ? days : null,
    ],
  );
  if (rowCount !== 1) throw new Error('the project is already launched');
}
