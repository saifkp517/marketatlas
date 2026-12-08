/**
 * New projects through the chat agent, in two moves the user sees:
 *   1. draft (a background job): Sonnet with web search writes the semantic spec from what the
 *      steward collected (draftSpec), the spec is dry-run on the last day of GDELT (previewSpec)
 *      and saved as an unlaunched draft (project.draft.semantic). Nothing is fetched. The summary
 *      the steward shows is written here, by code, from the preview: per-bucket volume, sample
 *      hits, warnings, and any existing project on the same topic.
 *   2. launch: only after the user confirmed in a later message (the gate is in kitchen.ts). Goes
 *      through createProjectFromSpec like the manual dialog, so the domain step and status match.
 * The user can also open the draft in the project dialog and edit it before launching.
 */
import { MAX_BACKFILL_DAYS } from '../pipeline/fetch/limits';
import {
  createProjectFromSpec,
  draftSpec,
  getProjectSpec,
  saveSpecDraft,
  SPEC_LIMITS,
} from '../projects/semantic-create';
import { previewSpec, type SpecPreview } from '../projects/spec-preview';

export interface ProjectSpec {
  name: string;
  description?: string;
  /** What to watch: events, actors, markets, in the user's words. */
  topics: string;
  /** The kinds of news the user picked: one bucket each. */
  angles?: string[];
  /** Close but unwanted news. */
  exclude?: string[];
  /** Where, if the user cares about a place. */
  region?: string;
  /** Headlines the user pasted as "this is what I mean". */
  examples?: string[];
  /** Days of GDELT history to fill in when launched. */
  backfillDays: number;
}

export function checkSpec(a: Record<string, unknown>): ProjectSpec {
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
  const name = str('name');
  const topics = str('topics');
  if (!name) throw new Error('name is required');
  if (!topics) throw new Error('topics is required: ask the user what to watch for');
  let days = SPEC_LIMITS.defaultBackfillDays;
  if (a.backfillDays !== undefined && a.backfillDays !== null && a.backfillDays !== '') {
    days = Number(a.backfillDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_BACKFILL_DAYS)
      throw new Error(`backfillDays must be a whole number from 1 to ${MAX_BACKFILL_DAYS}`);
  }
  const list = (k: string, max: number) =>
    Array.isArray(a[k]) ? (a[k] as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, max) : [];
  const examples = list('examples', 20);
  const angles = list('angles', 8);
  const exclude = list('exclude', 10);
  return {
    name,
    description: str('description') || undefined,
    topics,
    region: str('region') || undefined,
    angles: angles.length ? angles : undefined,
    exclude: exclude.length ? exclude : undefined,
    examples: examples.length ? examples : undefined,
    backfillDays: days,
  };
}

/** The intent the spec writer reads: everything the steward collected. */
export function intentOf(s: ProjectSpec): string {
  return [
    `Project "${s.name}". Watch: ${s.topics}.`,
    s.region ? `Where: ${s.region}.` : '',
    s.angles?.length ? `One bucket per kind of news the user picked:\n- ${s.angles.join('\n- ')}` : '',
    s.exclude?.length ? `Leave out (use as negatives):\n- ${s.exclude.join('\n- ')}` : '',
    s.description ? `The user's goal: ${s.description}` : '',
    s.examples?.length ? `Headlines the user says belong:\n- ${s.examples.join('\n- ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Step 1: write, dry-run and save the draft. Returns the draft id and its summary. */
export async function cookDraft(
  orgId: string,
  userId: string | null,
  s: ProjectSpec,
): Promise<{ projectId: string; summary: string; preview: SpecPreview }> {
  const spec = { ...(await draftSpec(intentOf(s), s.backfillDays)), name: s.name, ...(s.description ? { description: s.description } : {}) };
  const preview = await previewSpec(orgId, spec);
  const projectId = await saveSpecDraft(orgId, userId, spec);
  return { projectId, preview, summary: summarize(projectId, spec.backfillDays, preview) };
}

/** A plain-text summary of a draft, written by code, for the steward to show. */
export function summarize(projectId: string, days: number, p: SpecPreview): string {
  const lines = p.buckets.map(
    (b) =>
      `  - ${b.name}: ~${b.perDay}/day (threshold ${b.threshold})` +
      (b.top.length ? `\n      e.g. "${b.top.slice(0, 2).join('", "')}"` : '') +
      (b.nearMisses.length ? `\n      just missed: "${b.nearMisses[0]}"` : ''),
  );
  return [
    `Draft project ${projectId}: ~${p.perDay} headlines/day in a dry run on the last ${p.sample.hours}h (${p.sample.headlines} English headlines sampled).`,
    ...lines,
    `Launching fetches ${days} days of history.`,
    ...p.warnings.map((w) => `Warning: ${w}`),
    ...p.similar.map(
      (x) => `Similar existing project: "${x.name}" (${x.projectId}, similarity ${x.similarity}). Ask whether to edit that one instead.`,
    ),
    'The user can open the draft from the chat to edit buckets and thresholds before launching.',
  ].join('\n');
}

/** Step 2: launch a draft the user confirmed (they already saw any similar project). */
export async function launchDraft(
  orgId: string,
  projectId: string,
  userId: string | null,
  onCreated?: (id: string) => void,
): Promise<string> {
  const spec = await getProjectSpec(orgId, projectId);
  if (spec.launched) throw new Error('the project is already launched');
  const out = await createProjectFromSpec(orgId, userId, spec, {
    projectId,
    source: 'web',
    allowSimilar: true,
    onCreated,
  });
  return `project ${projectId} launched: fetching ${out.backfillDays} days of history has started`;
}
