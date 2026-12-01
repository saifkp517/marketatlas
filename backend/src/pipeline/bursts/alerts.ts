/**
 * Detections -> alerts. Reads the detections one pass wrote, then:
 *   - merges rows of the same scope (project, or one story) and the same slice into ONE alert
 *     (a spike and a building in the same cycle are one message)
 *   - lets project-level alerts through always, story-level only for the project's
 *     top `storyAlertTopN` stories by the current rank (rank.ts)
 *   - builds a facts-only payload: counts, outlets, observed vs expected, the detector's number
 *   - saves it (unique per scope + slice, so a rerun never sends twice) and hands it to the senders
 */
import type { Pool } from 'pg';
import { rankStories } from '../stories/rank';
import { STORY_CONFIG } from '../stories/config';
import { BURST_CONFIG, BurstConfig } from './config';
import { webhookFor } from './discord';
import type { DiscordEmbed, DiscordMessage } from './discord';
import type { Detection } from './detect';

export interface AlertFacts {
  scope: 'project' | 'story';
  projectId: string;
  projectName: string;
  storyId: string | null;
  /** Story: its top representative headline. Project: the project name. */
  title: string;
  /** Story: articles in the story. Project: articles in the 60-min window. */
  articleCount: number;
  outletCount: number;
  outlets: string[];
  firstSeen: string | null;
  sliceTs: string;
  spike?: { observed: number; expected: number; luckChance: number };
  building?: { observed: number; expected: number; cusumScore: number };
  link: string;
}

export interface Group {
  storyId: string | null;
  sliceTs: Date;
  spike?: Detection;
  building?: Detection;
}

/** Same scope + same slice = one alert. */
export function mergeDetections(ds: Detection[]): Group[] {
  const groups = new Map<string, Group>();
  for (const d of ds) {
    const key = `${d.storyId ?? 'project'}|${d.sliceTs.getTime()}`;
    const g = groups.get(key) ?? { storyId: d.storyId, sliceTs: d.sliceTs };
    g[d.kind] = d;
    groups.set(key, g);
  }
  return [...groups.values()].sort(
    (a, b) => a.sliceTs.getTime() - b.sliceTs.getTime(),
  );
}

/** Project groups always; story groups only when the story is in `top`. */
export function selectAlertable(groups: Group[], top: Set<string>): Group[] {
  return groups.filter((g) => g.storyId === null || top.has(g.storyId));
}

/**
 * Story alerts are for incidents only: in a project with a domain definition (labels on), a
 * story group whose story is not labeled incident (commentary, or not labeled yet) is dropped.
 * Project-level groups stay: they measure the project's overall volume. Projects without a
 * domain are unchanged. `dropped` says why per story: commentary, or not labeled yet.
 */
export async function incidentGate(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  groups: Group[],
): Promise<{
  kept: Group[];
  dropped: Map<string, 'not_incident' | 'unlabeled'>;
}> {
  const dropped = new Map<string, 'not_incident' | 'unlabeled'>();
  const ids = groups.flatMap((g) => (g.storyId ? [g.storyId] : []));
  if (!ids.length) return { kept: groups, dropped };
  const { rows } = await pool.query<{
    labeled: boolean;
    incidents: string[] | null;
    commentary: string[] | null;
  }>(
    `SELECT EXISTS (SELECT 1 FROM project_domain WHERE project_id = $1) AS labeled,
            (SELECT array_agg(story_id::text) FROM story_label_current
              WHERE story_id = ANY($2::uuid[]) AND label = 'incident') AS incidents,
            (SELECT array_agg(story_id::text) FROM story_label_current
              WHERE story_id = ANY($2::uuid[]) AND label = 'commentary') AS commentary`,
    [projectId, ids],
  );
  if (!rows[0].labeled) return { kept: groups, dropped };
  const ok = new Set(rows[0].incidents ?? []);
  const com = new Set(rows[0].commentary ?? []);
  for (const id of ids)
    if (!ok.has(id))
      dropped.set(id, com.has(id) ? 'not_incident' : 'unlabeled');
  return {
    kept: groups.filter((g) => g.storyId === null || ok.has(g.storyId)),
    dropped,
  };
}

export async function dropNonIncidentStories(
  pool: Pick<Pool, 'query'>,
  projectId: string,
  groups: Group[],
): Promise<Group[]> {
  return (await incidentGate(pool, projectId, groups)).kept;
}

/**
 * A spike already alerted for the same scope within `spikeCooldownSlices` before this slice:
 * drop the spike part of the group (and the group, if nothing else is left).
 */
export async function dropRepeatSpikes(
  pool: Pool,
  projectId: string,
  groups: Group[],
  cfg: BurstConfig = BURST_CONFIG,
): Promise<Group[]> {
  const out: Group[] = [];
  for (const g of groups) {
    if (g.spike) {
      const from = new Date(
        g.sliceTs.getTime() - cfg.spikeCooldownSlices * 15 * 60_000,
      );
      const { rowCount } = await pool.query(
        `SELECT 1 FROM burst_alert
          WHERE project_id = $1 AND story_id IS NOT DISTINCT FROM $2
            AND 'spike' = ANY(kinds) AND slice_ts >= $3 AND slice_ts < $4
          LIMIT 1`,
        [projectId, g.storyId, from, g.sliceTs],
      );
      if (rowCount) {
        const rest: Group = {
          storyId: g.storyId,
          sliceTs: g.sliceTs,
          building: g.building,
        };
        if (rest.building) out.push(rest);
        continue;
      }
    }
    out.push(g);
  }
  return out;
}

export interface Senders {
  /** In-app notice to the workspace members. */
  notify(a: {
    organizationId: string;
    title: string;
    body: string;
  }): Promise<void>;
  /** Discord: returns whether it was sent. Never throws. */
  discord(
    url: string | null,
    msg: DiscordMessage,
  ): Promise<'sent' | 'failed' | 'skipped'>;
}

const fmt = (n: number) => (n >= 100 ? n.toFixed(0) : n.toFixed(1));
const fmtLuck = (p: number) =>
  p < 0.0001 ? p.toExponential(1) : p.toPrecision(2);

/** One plain-text line per detector hit. Facts only. */
export function factLines(f: AlertFacts): string[] {
  const lines: string[] = [];
  if (f.spike)
    lines.push(
      `Last 60 min: ${f.spike.observed} articles, expected ${fmt(f.spike.expected)}; chance of that by luck ${fmtLuck(f.spike.luckChance)}`,
    );
  if (f.building)
    lines.push(
      `This 15-min slice: ${f.building.observed} articles, expected ${fmt(f.building.expected)}; CUSUM score ${fmt(f.building.cusumScore)}`,
    );
  return lines;
}

const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1)}…` : s;

export function alertTitle(f: AlertFacts): string {
  return f.scope === 'story'
    ? `Story burst: ${clip(f.title, 200)}`
    : `Project burst: ${clip(f.projectName, 200)}`;
}

export function alertText(f: AlertFacts): string {
  const out = [
    ...factLines(f),
    f.scope === 'story'
      ? `Articles in story: ${f.articleCount}`
      : `Articles in last 60 min: ${f.articleCount}`,
    `Outlets: ${f.outletCount}${f.outlets.length ? ` (${f.outlets.join(', ')})` : ''}`,
  ];
  if (f.firstSeen) out.push(`First seen: ${f.firstSeen}`);
  out.push(f.link);
  return out.join('\n');
}

export function discordMessage(f: AlertFacts): DiscordMessage {
  const fields = [
    {
      name: f.scope === 'story' ? 'Articles' : 'Articles (last 60 min)',
      value: String(f.articleCount),
      inline: true,
    },
    {
      name: 'Outlets',
      value: clip(
        `${f.outletCount}${f.outlets.length ? ` (${f.outlets.join(', ')})` : ''}`,
        1000,
      ),
      inline: true,
    },
  ];
  if (f.firstSeen)
    fields.push({ name: 'First seen', value: f.firstSeen, inline: true });
  if (f.spike)
    fields.push({
      name: 'Last 60 min (Poisson)',
      value: `observed ${f.spike.observed}, expected ${fmt(f.spike.expected)}, chance by luck ${fmtLuck(f.spike.luckChance)}`,
      inline: false,
    });
  if (f.building)
    fields.push({
      name: 'This 15-min slice (CUSUM)',
      value: `observed ${f.building.observed}, expected ${fmt(f.building.expected)}, score ${fmt(f.building.cusumScore)}`,
      inline: false,
    });
  const embed: DiscordEmbed = {
    title: alertTitle(f),
    url: f.link,
    description:
      f.scope === 'story' ? `Project: ${clip(f.projectName, 200)}` : undefined,
    color: f.spike ? 0xd9534f : 0xf0ad4e,
    fields,
    timestamp: f.sliceTs,
    footer: { text: 'MarketAtlas' },
  };
  return { embeds: [embed] };
}

export interface AlertRecord {
  id: string;
  facts: AlertFacts;
  discord: 'sent' | 'failed' | 'skipped';
}

const frontendUrl = () => process.env.FRONTEND_URL ?? 'http://localhost:3000';

/** Why a detector hit did not become an alert (detections.reason). */
export type SuppressReason =
  | 'not_top_ranked'
  | 'not_incident'
  | 'unlabeled'
  | 'spike_cooldown'
  | 'already_alerted';

interface Decision {
  id: string;
  outcome: 'fired' | 'suppressed';
  reason: SuppressReason | null;
  alertId: string | null;
}

/** Save what was decided for each detector hit. The first decision stands (a rerun changes nothing). */
async function decide(pool: Pick<Pool, 'query'>, ds: Decision[]) {
  if (!ds.length) return;
  await pool.query(
    `UPDATE detections d SET outcome = v.outcome, reason = v.reason, alert_id = v.alert_id
       FROM unnest($1::uuid[], $2::text[], $3::text[], $4::uuid[]) AS v(id, outcome, reason, alert_id)
      WHERE d.id = v.id AND d.outcome IS NULL`,
    [
      ds.map((d) => d.id),
      ds.map((d) => d.outcome),
      ds.map((d) => d.reason),
      ds.map((d) => d.alertId),
    ],
  );
}

/** Hits of the groups in `before` that are no longer in `after` (a whole group, or just its spike). */
function lost(
  before: Group[],
  after: Group[],
  reason: SuppressReason | ((g: Group) => SuppressReason),
) {
  const key = (g: Group) => `${g.storyId ?? 'project'}|${g.sliceTs.getTime()}`;
  const left = new Map(after.map((g) => [key(g), g]));
  const out: Decision[] = [];
  for (const g of before)
    for (const k of ['spike', 'building'] as const) {
      const d = g[k];
      if (d && !left.get(key(g))?.[k])
        out.push({
          id: d.id,
          outcome: 'suppressed',
          reason: typeof reason === 'string' ? reason : reason(g),
          alertId: null,
        });
    }
  return out;
}

export async function deliverAlerts(
  pool: Pool,
  projectId: string,
  detections: Detection[],
  senders: Senders,
  now: Date = new Date(),
  cfg: BurstConfig = BURST_CONFIG,
): Promise<AlertRecord[]> {
  if (!detections.length) return [];
  let groups = mergeDetections(detections);

  // Each gate that drops a hit records why (detections.outcome / reason): the alert history
  // keeps what was suppressed, not only what fired.
  const storyGroups = groups.filter((g) => g.storyId);
  const ranked = storyGroups.length
    ? await rankStories(
        pool,
        projectId,
        { limit: cfg.storyAlertTopN, now },
        STORY_CONFIG,
      )
    : [];
  const byId = new Map(ranked.map((r) => [r.id, r]));
  let before = groups;
  groups = selectAlertable(groups, new Set(byId.keys()));
  const decisions = lost(before, groups, 'not_top_ranked');
  before = groups;
  const gate = await incidentGate(pool, projectId, groups);
  groups = gate.kept;
  decisions.push(
    ...lost(
      before,
      groups,
      (g) => gate.dropped.get(g.storyId as string) ?? 'not_incident',
    ),
  );
  before = groups;
  groups = await dropRepeatSpikes(pool, projectId, groups, cfg);
  decisions.push(...lost(before, groups, 'spike_cooldown'));
  await decide(pool, decisions);
  if (!groups.length) return [];

  const p = (
    await pool.query<{
      name: string;
      organization_id: string;
      discord_webhook_url: string | null;
    }>(
      `SELECT name, organization_id, discord_webhook_url FROM project WHERE id = $1`,
      [projectId],
    )
  ).rows[0];
  if (!p) return [];
  const link = `${frontendUrl()}/projects/${projectId}`;
  const webhook = webhookFor(p.discord_webhook_url);

  const out: AlertRecord[] = [];
  for (const g of groups) {
    const facts = await buildFacts(pool, projectId, p.name, link, g, byId, cfg);
    const kinds = [g.spike && 'spike', g.building && 'building'].filter(
      Boolean,
    ) as string[];
    const hits = [g.spike, g.building].filter(Boolean) as Detection[];
    const saved = await pool.query<{ id: string }>(
      `INSERT INTO burst_alert (project_id, story_id, slice_ts, kinds, detection_ids, facts, created_at)
       VALUES ($1, $2, $3, $4::text[], $5::uuid[], $6::jsonb, $7)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        projectId,
        g.storyId,
        g.sliceTs,
        kinds,
        hits.map((d) => d.id),
        JSON.stringify(facts),
        now,
      ],
    );
    if (!saved.rowCount) {
      // already alerted for this scope and slice
      await decide(
        pool,
        hits.map((d) => ({
          id: d.id,
          outcome: 'suppressed',
          reason: 'already_alerted',
          alertId: null,
        })),
      );
      continue;
    }
    const id = saved.rows[0].id;
    await decide(
      pool,
      hits.map((d) => ({
        id: d.id,
        outcome: 'fired',
        reason: null,
        alertId: id,
      })),
    );
    try {
      await senders.notify({
        organizationId: p.organization_id,
        title: alertTitle(facts),
        body: alertText(facts),
      });
    } catch {
      /* in-app notice failed: the Discord message and the saved alert still stand */
    }
    const discord = await senders.discord(webhook, discordMessage(facts));
    await pool.query(
      `UPDATE burst_alert SET discord_status = $2 WHERE id = $1`,
      [id, discord],
    );
    out.push({ id, facts, discord });
  }
  return out;
}

async function buildFacts(
  pool: Pool,
  projectId: string,
  projectName: string,
  link: string,
  g: Group,
  ranked: Map<string, Awaited<ReturnType<typeof rankStories>>[number]>,
  cfg: BurstConfig,
): Promise<AlertFacts> {
  const base = {
    projectId,
    projectName,
    storyId: g.storyId,
    sliceTs: g.sliceTs.toISOString(),
    link,
    spike: g.spike && {
      observed: g.spike.observed,
      expected: g.spike.expected,
      luckChance: g.spike.luckChance as number,
    },
    building: g.building && {
      observed: g.building.observed,
      expected: g.building.expected,
      cusumScore: g.building.cusumScore as number,
    },
  };
  if (g.storyId) {
    const s = ranked.get(g.storyId);
    if (!s) throw new Error('story not ranked');
    return {
      ...base,
      scope: 'story',
      title: s.headline ?? '(no headline yet)',
      articleCount: s.articleCount,
      outletCount: s.outletCount,
      outlets: s.outlets.slice(0, cfg.alertOutlets),
      firstSeen: s.firstSeen.toISOString(),
    };
  }
  // project level: outlets and articles of the 60-min window ending with this slice
  const from = new Date(g.sliceTs.getTime() - 45 * 60_000);
  const { rows } = await pool.query<{ source: string; n: number }>(
    `SELECT source, count(*)::int n FROM article
      WHERE project_id = $1 AND file_stamp >= $2 AND file_stamp <= $3 AND source <> ''
      GROUP BY source ORDER BY n DESC, source`,
    [projectId, stampOf(from), stampOf(g.sliceTs)],
  );
  return {
    ...base,
    scope: 'project',
    title: projectName,
    articleCount: rows.reduce((s, r) => s + r.n, 0),
    outletCount: rows.length,
    outlets: rows.slice(0, cfg.alertOutlets).map((r) => r.source),
    firstSeen: null,
  };
}

const stampOf = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
