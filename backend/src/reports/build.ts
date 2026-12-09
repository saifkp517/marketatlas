/**
 * Reports: a fixed template filled from the research labels. The code fills every number,
 * table and source; Haiku (claude CLI) only writes a 1-2 sentence factual summary per story
 * behind the top spike, plus an overview paragraph restating code-computed facts. No judgments, no predictions.
 */
import { runLabel, type LabelResult } from '../labels/run';
import { runClaude } from '../llm/claude-cli';
import { LABEL_CONFIG } from '../pipeline/labels/config';
import type { Q } from '../labels/shape';

export type ReportKind = 'weekly' | 'custom';
export type TimeRange = string | { from: string; to: string };

const SYSTEM =
  'You summarise news stories from their headlines. For each story write 1 or 2 plain factual sentences saying what ' +
  'the headlines report. Use only the headlines given. No opinions, no judgments, no predictions, no advice, no numbers ' +
  'that are not in the headlines. Reply with a JSON array of strings, one per story, in order, and nothing else.';

const OVERVIEW_SYSTEM =
  'You write the overview paragraph of a news monitoring report. You get a sheet of facts computed by code. ' +
  'Write 3 or 4 plain sentences that restate the most important facts: how coverage changed vs before, the main ' +
  'spike and the story behind it, who and where. Use only the facts given and copy numbers exactly. No opinions, ' +
  'no judgments about importance or risk, no causes that are not stated, no predictions, no advice. Plain text only.';

async function overview(facts: string): Promise<string | null> {
  try {
    const r = await runClaude({ model: LABEL_CONFIG.summaryModel, system: OVERVIEW_SYSTEM, prompt: facts, timeoutMs: 120_000 });
    return r.text.trim() || null;
  } catch {
    return null;
  }
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const pct = (x: number | undefined) => (x === undefined ? '?' : `${Math.round(x * 100)}%`);

const data = (r: LabelResult): any => (r.status === 'ready' ? r.data : null);

async function headlinesOf(pool: Q, projectId: string, storyId: string, from: string, to: string) {
  const { rows } = await pool.query<{ title: string; url: string; source: string; ts: Date }>(
    `SELECT a.title, a.url, a.ts, a.source FROM article a
      WHERE a.project_id = $1 AND a.story_id = $2 AND a.duplicate_of IS NULL AND a.ts IS NOT NULL
        AND a.ts >= $3::timestamptz AND a.ts < $4::timestamptz
      ORDER BY a.ts LIMIT 12`,
    [projectId, storyId, from, to],
  );
  return rows;
}

async function summarise(titles: string[][]): Promise<string[]> {
  if (!titles.length) return [];
  const prompt = titles.map((t, i) => [`STORY ${i + 1}`, ...t.map((h) => `- ${h}`)].join('\n')).join('\n\n');
  try {
    const r = await runClaude({ model: LABEL_CONFIG.summaryModel, system: SYSTEM, prompt, timeoutMs: 120_000 });
    const arr = JSON.parse(r.text.slice(r.text.indexOf('['), r.text.lastIndexOf(']') + 1));
    if (Array.isArray(arr)) return titles.map((_, i) => (typeof arr[i] === 'string' ? arr[i] : ''));
  } catch {
    /* summaries are optional: the numbers stand without them */
  }
  return titles.map(() => '');
}

/** Builds the report payload for one window. */
export async function buildReport(pool: Q, projectId: string, timeRange: TimeRange) {
  const tr = { time_range: timeRange };
  const [esc, unusual, who, where, now] = await Promise.all([
    runLabel(pool, projectId, 'CHAIN_escalation', tr),
    runLabel(pool, projectId, 'CHAIN_unusual_today', tr),
    runLabel(pool, projectId, 'A8', tr),
    runLabel(pool, projectId, 'A7', tr),
    runLabel(pool, projectId, 'B3', {}),
  ]);
  const e = data(esc);
  if (!e) throw new Error(`no report for this window: ${JSON.stringify(esc).slice(0, 300)}`);
  const u = data(unusual);
  const a8 = data(who);
  const a7 = data(where);
  const b3 = data(now);
  const window = e.window as { from: string; to: string };

  const top = ((u?.storiesBehindTopSpike ?? []) as any[]).slice(0, 3);
  const heads = await Promise.all(top.map((s) => headlinesOf(pool, projectId, s.id, window.from, window.to)));
  const summaries = await summarise(heads.map((h, i) => (h.length ? h.map((x) => x.title) : [top[i].title])));

  const notes: string[] = [];
  for (const r of [esc, unusual, who, where, now]) if (r.status !== 'ready') notes.push(`${r.label}: ${r.status}`);
  notes.push(
    '"Before" is the equal period right before the window.',
    'Flags: up/down = more than 20% change vs before; flat otherwise; too_few = under 10 in both periods.',
    'Spikes: hours with z >= 3, at least 5 headlines and 3 above the expected level.',
  );
  if (a8?.headlines !== undefined && a8.headlines !== e.headlineVolume?.now)
    notes.push(`"Who" counts the ${a8.headlines} headlines that name at least one entity.`);
  if (b3?.moment?.ingestCoverage !== undefined)
    notes.push(`Ingest coverage, last 24h: ${Math.round(b3.moment.ingestCoverage * 100)}%.`);
  notes.push('Story summaries are written by an LLM from the headlines only; every number comes from code.');

  const facts = [
    `Window: ${day(window.from)} to ${day(window.to)}, compared with the equal period before.`,
    `Headlines: ${e.headlineVolume?.now} now vs ${e.headlineVolume?.before} before (${e.headlineVolume?.flag}).`,
    `New incidents: ${e.newIncidents?.now} now vs ${e.newIncidents?.before} before (${e.newIncidents?.flag}).`,
    ...((u?.spikes ?? []) as any[]).slice(0, 3).map((x) => `Spike ${fmt(x.from)} to ${fmt(x.to)}: ${x.observed} headlines vs ${x.expected} expected (${x.strength}).`),
    ...top.map((s, i) => `Story behind the top spike: "${s.title}", ${s.headlines} headlines from ${s.publishers} outlets.${summaries[i] ? ' Summary: ' + summaries[i] : ''}`),
    `Most named: ${((a8?.entities ?? []) as any[]).slice(0, 6).map((x) => `${x.name} ${x.headlines} (before ${x.before})`).join(', ')}.`,
    `Countries: ${((a7?.countries ?? []) as any[]).slice(0, 4).map((x) => `${x.name} ${pct(x.share)}`).join(', ')}.`,
    ...((e.incidentHeadlines ?? []) as any[]).map((x) => `Incident ${day(x.at)}: ${x.title} (${x.source}).`),
  ].join('\n');
  const summary = await overview(facts);
  if (summary) notes.push('The overview is written by an LLM from the computed facts only.');

  return {
    overview: summary,
    window,
    comparison: (e.comparison ?? null) as { from: string; to: string } | null,
    headline: {
      headlines: e.headlineVolume,
      incidents: e.newIncidents,
      topCountry: { now: e.geography?.topCountryNow ?? null, before: e.geography?.topCountryBefore ?? null, flag: e.geography?.concentrationFlag ?? null },
    },
    spikes: { flag: u?.flag ?? null, spikes: u?.spikes ?? [], drops: u?.drops ?? [] },
    stories: top.map((s, i) => ({
      id: s.id,
      title: s.title,
      headlines: s.headlines,
      publishers: s.publishers,
      inSpike: s.inSpike,
      firstAt: s.firstAt,
      lastAt: s.lastAt,
      summary: summaries[i] || null,
      sources: heads[i].slice(0, 5).map((h) => ({ title: h.title, url: h.url, source: h.source, at: new Date(h.ts).toISOString() })),
    })),
    who: { headlines: a8?.headlines ?? null, entities: a8?.entities ?? [], pairs: (a8?.pairs ?? []).slice(0, 8) },
    where: { headlines: a7?.headlines ?? null, countries: a7?.countries ?? [], rising: a7?.rising ?? [] },
    incidents: e.incidentHeadlines ?? [],
    rightNow: b3 ? { asOf: b3.asOf, moment: b3.moment, stories: b3.stories ?? [] } : null,
    notes,
  };
}

const COLS = 'id, kind, window_from AS "windowFrom", window_to AS "windowTo", created_at AS "createdAt"';

/** Builds and stores a report; returns the row with its payload. */
export async function createReport(pool: Q, projectId: string, kind: ReportKind, timeRange: TimeRange) {
  const payload = await buildReport(pool, projectId, timeRange);
  const { rows } = await pool.query(
    `INSERT INTO project_report (project_id, kind, window_from, window_to, payload)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`,
    [projectId, kind, payload.window.from, payload.window.to, JSON.stringify(payload)],
  );
  return { ...rows[0], payload };
}

export async function listReports(pool: Q, projectId: string) {
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM project_report WHERE project_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [projectId],
  );
  return rows;
}

export async function getReport(pool: Q, projectId: string, id: string) {
  const { rows } = await pool.query(`SELECT ${COLS}, payload FROM project_report WHERE project_id = $1 AND id = $2`, [projectId, id]);
  return rows[0] ?? null;
}

/** The daily job: a weekly report (last 7 days) for every launched project. */
export async function weeklyForAll(pool: Q, log: (m: string) => void = console.log) {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM project WHERE archived_at IS NULL AND launched_at IS NOT NULL`,
  );
  for (const p of rows) {
    try {
      const r = await createReport(pool, p.id, 'weekly', '7d');
      log(`report ${r.id} for project ${p.id}`);
    } catch (e) {
      log(`report for project ${p.id} failed: ${(e as Error).message}`);
    }
  }
}
