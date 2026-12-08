/**
 * runLabel: the one entry point. Checks params against the registry, resolves windows and
 * defaults, runs the label, and returns compact JSON for an LLM.
 *
 * Every result has a `status`:
 *   ready         { label, used, data, rules? }  used = the params after defaults
 *   needs_info    { label, missing, unsupported_filters, invalid, question_hint }
 *                 The chat asks the user (a missing value, or a filter the code cannot apply:
 *                 narrow differently, or go ahead without it). Nothing is silently dropped.
 *   insufficient  { label, need }       not enough data for this chart in this window
 *   not_found     { label, what }       a story / publisher / entity / place that is not there
 *   unsupported   { label, reason }     the label cannot be answered at all (B9)
 *   error         { label, message }    unknown label, or the computation failed
 */
import { optionsBlock, REGISTRY } from './registry';
import type { Ctx, Input, Q } from './shape';
import { clockOf, parseRangeParam, windowOf, withComparison, type RangeParam } from './window';

export type LabelResult = Record<string, unknown> & { status: string; label: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

export async function runLabel(pool: Q, projectId: string, label: string, params: Record<string, unknown> = {}): Promise<LabelResult> {
  const d = REGISTRY.get(label);
  if (!d) return { status: 'error', label, message: `unknown label; known: ${[...REGISTRY.keys()].join(', ')}` };

  const missing: string[] = [];
  const unsupported: string[] = [];
  const invalid: Record<string, string> = {};
  const p: Record<string, any> = {};
  const used: Record<string, unknown> = {};

  // filters the code cannot apply: the chat asks the user, never drop them silently
  for (const k of d.unsupported ?? []) if (!blank(params[k])) unsupported.push(k);
  const known = new Set(['time_range', 'comparison_range', ...Object.keys(d.required ?? {}), ...(d.optional ?? []), ...(d.unsupported ?? [])]);
  for (const k of Object.keys(params)) if (!known.has(k) && !blank(params[k])) unsupported.push(k);

  for (const [k, def] of Object.entries(d.required ?? {})) {
    const v = blank(params[k]) ? def : params[k];
    if (blank(v)) missing.push(k);
    else p[k] = v;
  }
  for (const k of d.optional ?? []) if (!blank(params[k])) p[k] = params[k];

  for (const [k, vals] of Object.entries(d.enums ?? {})) {
    if (p[k] === undefined) continue;
    const list = Array.isArray(p[k]) ? p[k] : [p[k]];
    const bad = list.filter((x: unknown) => !vals.includes(String(x).toLowerCase()));
    if (bad.length) invalid[k] = `${bad.join(', ')} is not one of ${vals.join(', ')}`;
    else p[k] = Array.isArray(p[k]) ? list.map((x: unknown) => String(x).toLowerCase()) : String(p[k]).toLowerCase();
  }
  if (p.story_id !== undefined && !UUID.test(String(p.story_id))) invalid.story_id = 'must be a story id (uuid)';
  if (p.after_timestamp !== undefined && isNaN(Date.parse(p.after_timestamp))) invalid.after_timestamp = 'must be an ISO time';

  const range = (k: 'time_range' | 'comparison_range', def?: RangeParam): RangeParam | undefined => {
    if (blank(params[k])) return def;
    const r = parseRangeParam(params[k]);
    if (typeof r === 'string' && !['today', '24h', '3d', '7d', '14d', '30d', 'all'].includes(r)) {
      invalid[k] = r;
      return undefined;
    }
    return r as RangeParam;
  };
  const tr = d.time ? range('time_range', d.time) : d.optional?.includes('time_range') ? range('time_range') : d.fixedWindow;
  const cr = d.comparison ? range('comparison_range') : undefined;
  if (!d.time && !d.optional?.includes('time_range') && !blank(params.time_range)) unsupported.push('time_range');
  if (!d.comparison && !blank(params.comparison_range)) unsupported.push('comparison_range');

  const clock = await clockOf(pool, projectId);
  if (!clock) return { status: 'insufficient', label, need: 'headlines with a timestamp in this project' };

  let w = d.time || d.fixedWindow ? windowOf(clock, tr!) : null;
  let cmp: Input['cmp'] = null;
  if (w && d.comparison) {
    if (cr) {
      const x = withComparison(clock, w, cr);
      w = x.w;
      cmp = { w: windowOf(clock, cr), adjacent: x.adjacent };
      if (label === 'A6' && !x.adjacent) invalid.comparison_range = 'structural change compares only with the period right before the window';
    } else {
      cmp = { w: windowOf(clock, { from: w.prev!.from.toISOString(), to: w.prev!.to.toISOString() }), adjacent: true };
    }
  }

  if (missing.length || unsupported.length || Object.keys(invalid).length) {
    const hint: string[] = [];
    if (missing.length) hint.push(`ask the user for ${missing.join(' and ')}`);
    if (unsupported.length)
      hint.push(`${label} cannot filter by ${[...new Set(unsupported)].join(', ')}: ask the user whether to go ahead without it or narrow another way`);
    if (Object.keys(invalid).length) hint.push(`fix ${Object.keys(invalid).join(', ')}`);
    return { status: 'needs_info', label, missing, unsupported_filters: [...new Set(unsupported)], invalid, question_hint: hint.join('; ') };
  }

  if (d.time) used.time_range = typeof tr === 'string' ? tr : { from: w!.from.toISOString(), to: w!.to.toISOString() };
  if (cmp) used.comparison_range = { from: cmp.w.from.toISOString(), to: cmp.w.to.toISOString() };
  Object.assign(used, p);
  if (d.optional?.includes('time_range') && tr) p.time_range = tr;

  const ctx: Ctx = { pool, projectId, clock };
  try {
    const out = await d.run(ctx, { w, cmp, p });
    return out.status === 'ready' ? { status: 'ready', label, used, data: out.data, ...(out.rules ? { rules: out.rules } : {}) } : { ...out, label };
  } catch (e) {
    return { status: 'error', label, message: e instanceof Error ? e.message : String(e) };
  }
}

/** What Jev needs before choosing: the options block and the project's now (time words → ranges). */
export async function labelsInfo(pool: Q, projectId?: string) {
  const clock = projectId ? await clockOf(pool, projectId) : null;
  const p = projectId
    ? (await pool.query<{ name: string; description: string | null }>(`SELECT name, description FROM project WHERE id = $1`, [projectId])).rows[0]
    : undefined;
  return {
    options: optionsBlock(),
    project: p ? { name: p.name, description: p.description } : null,
    asOf: clock?.asOf.toISOString() ?? null,
    firstHeadline: clock?.first.toISOString() ?? null,
  };
}
