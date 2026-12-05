import "server-only";
import { q, type Row } from "./db";
import { DAY_MS, isoDay, type Benchmarks, type ChatSums, type Compare } from "./types";

// Every number on the dashboard is an aggregate of tables the product already writes.
// Ranges are UTC days; `start` is inclusive, `end` the exclusive day after the last one.

const num = (v: unknown) => (v == null ? 0 : Number(v));
const DAY = (col: string) => `to_char(date_trunc('day', ${col} AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`;

/** Summed token, cost and tool counts of assistant chat turns. */
const CHAT_SUMS = `
  count(*)::int AS turns,
  coalesce(sum((m.usage->>'input')::float8), 0) AS input,
  coalesce(sum((m.usage->>'output')::float8), 0) AS output,
  coalesce(sum((m.usage->>'cacheRead')::float8), 0) AS cache_read,
  coalesce(sum((m.usage->>'cacheCreate')::float8), 0) AS cache_write,
  coalesce(sum(m.cost_usd), 0)::float8 AS cost,
  coalesce(sum(t.calls), 0)::int AS tool_calls,
  coalesce(sum(t.errors), 0)::int AS tool_errors,
  coalesce(sum(t.ms), 0)::float8 AS tool_ms,
  count(*) FILTER (WHERE m."check"->>'checked' = 'true')::int AS checked,
  count(*) FILTER (WHERE m."check"->>'checked' = 'true' AND m."check"->>'ok' = 'true')::int AS passed,
  count(m.latency_ms)::int AS timed,
  coalesce(sum(m.latency_ms), 0)::float8 AS latency_ms,
  count(m.attempts)::int AS counted,
  count(*) FILTER (WHERE m.attempts > 1)::int AS retried`;

const CHAT_FROM = `
  FROM chat_message m
  CROSS JOIN LATERAL (
    SELECT count(*) AS calls,
           count(*) FILTER (WHERE e ? 'error') AS errors,
           coalesce(sum((e->>'ms')::float8), 0) AS ms
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.trace) = 'array' THEN m.trace ELSE '[]'::jsonb END) e
  ) t
  WHERE m.role = 'assistant' AND m.created_at >= $1 AND m.created_at < $2`;

function chatOut(r: Row): ChatSums {
  return {
    day: (r.day as string | undefined) ?? null,
    model: (r.model as string | null) ?? null,
    turns: num(r.turns),
    input: num(r.input),
    output: num(r.output),
    cacheRead: num(r.cache_read),
    cacheWrite: num(r.cache_write),
    cost: num(r.cost),
    toolCalls: num(r.tool_calls),
    toolErrors: num(r.tool_errors),
    toolMs: num(r.tool_ms),
    checked: num(r.checked),
    passed: num(r.passed),
    timed: num(r.timed),
    latencyMs: num(r.latency_ms),
    counted: num(r.counted),
    retried: num(r.retried),
  };
}

const bounds = (from: string, to: string) => [new Date(`${from}T00:00:00Z`), new Date(Date.parse(`${to}T00:00:00Z`) + DAY_MS)];

export async function getCompare(aFrom: string, aTo: string, bFrom: string, bTo: string): Promise<Compare> {
  const run = (f: string, t: string) =>
    q(`SELECT m.model, ${CHAT_SUMS} ${CHAT_FROM} GROUP BY 1`, bounds(f, t)).then((rows) => rows.map(chatOut));
  const [a, b] = await Promise.all([run(aFrom, aTo), run(bFrom, bTo)]);
  return { a: { from: aFrom, to: aTo, models: a }, b: { from: bFrom, to: bTo, models: b } };
}

export async function getBenchmarks(from: string, to: string): Promise<Benchmarks> {
  const p = bounds(from, to);
  const dayCount = Math.round((p[1].getTime() - p[0].getTime()) / DAY_MS);
  const incoming = process.env.FETCH_ENABLED === "1";

  const [
    projects,
    ingestRows,
    articleRows,
    droppedRows,
    freshness,
    embedRows,
    storyRows,
    labelDays,
    labelKinds,
    detectionDays,
    alertDays,
    chatDays,
    sessionRows,
    jobDays,
    jobRows,
    agentLogRows,
  ] = await Promise.all([
    q(`SELECT id, name, archived_at, launched_at, backfill_days, fetch_paused FROM project ORDER BY created_at`),
    q(
      `SELECT project_id, ${DAY("file_time")} AS day,
              count(*) FILTER (WHERE status = 'ok')::int AS ok,
              count(*) FILTER (WHERE status = 'missing')::int AS missing,
              count(*) FILTER (WHERE status = 'error')::int AS error,
              count(*) FILTER (WHERE attempts > 1)::int AS retried
         FROM ingest_log WHERE file_time >= $1 AND file_time < $2 GROUP BY 1, 2`,
      p,
    ),
    q(
      `SELECT project_id, ${DAY("ts")} AS day, count(*)::int AS kept,
              count(*) FILTER (WHERE duplicate_of IS NOT NULL)::int AS dup
         FROM article WHERE ts >= $1 AND ts < $2 GROUP BY 1, 2`,
      p,
    ),
    q(
      `SELECT project_id, ${DAY("slice_ts")} AS day, count(*)::int AS n
         FROM dropped_article WHERE slice_ts >= $1 AND slice_ts < $2 GROUP BY 1, 2`,
      p,
    ),
    q(
      `SELECT pr.id AS project_id,
              (SELECT l.file_time FROM ingest_log l WHERE l.project_id = pr.id AND l.status = 'ok'
                ORDER BY l.file_time DESC LIMIT 1) AS last_ok
         FROM project pr`,
    ),
    q(
      `SELECT project_id, count(*) FILTER (WHERE deduped_at IS NULL)::int AS not_deduped,
              count(*) FILTER (WHERE embedding IS NULL)::int AS not_embedded
         FROM article WHERE ts >= $1 AND ts < $2 GROUP BY 1`,
      p,
    ),
    q(
      `SELECT ${DAY("created_at")} AS day, count(*)::int AS built
         FROM stories WHERE created_at >= $1 AND created_at < $2 GROUP BY 1`,
      p,
    ),
    q(
      `SELECT ${DAY("created_at")} AS day, count(*)::int AS labels, avg(confidence)::float8 AS confidence,
              count(*) FILTER (WHERE confidence < 0.7)::int AS low_conf
         FROM article_label WHERE created_at >= $1 AND created_at < $2 GROUP BY 1`,
      p,
    ),
    q(
      `SELECT label::text AS label, source::text AS source, model_version, count(*)::int AS n
         FROM article_label WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2, 3 ORDER BY n DESC`,
      p,
    ),
    q(
      `SELECT ${DAY("slice_ts")} AS day, kind, outcome, reason, count(*)::int AS n
         FROM detections WHERE slice_ts >= $1 AND slice_ts < $2 GROUP BY 1, 2, 3, 4`,
      p,
    ),
    q(
      `SELECT ${DAY("slice_ts")} AS day, coalesce(discord_status, 'none') AS status, count(*)::int AS n
         FROM burst_alert WHERE slice_ts >= $1 AND slice_ts < $2 GROUP BY 1, 2`,
      p,
    ),
    q(`SELECT ${DAY("m.created_at")} AS day, m.model, ${CHAT_SUMS} ${CHAT_FROM} GROUP BY 1, 2 ORDER BY 1`, p),
    q(
      `SELECT count(*)::int AS sessions, coalesce(avg(g.n), 0)::float8 AS avg_messages,
              coalesce(avg(g.span), 0)::float8 AS avg_span_s, coalesce(max(g.span), 0)::float8 AS max_span_s
         FROM (SELECT session_id, count(*) AS n, extract(epoch FROM max(created_at) - min(created_at)) AS span
                 FROM chat_message WHERE created_at >= $1 AND created_at < $2 GROUP BY session_id) g`,
      p,
    ),
    q(
      `SELECT ${DAY("created_at")} AS day, kind, model, count(*)::int AS jobs,
              coalesce(sum(cost_usd), 0)::float8 AS cost,
              coalesce(sum((usage->>'input')::float8), 0) AS input,
              coalesce(sum((usage->>'output')::float8), 0) AS output,
              coalesce(sum((usage->>'cacheRead')::float8), 0) AS cache_read,
              coalesce(sum((usage->>'cacheCreate')::float8), 0) AS cache_write
         FROM research_job WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2, 3 ORDER BY 1`,
      p,
    ),
    q(
      `SELECT kind, status, count(*)::int AS jobs,
              avg(extract(epoch FROM finished_at - started_at))
                FILTER (WHERE finished_at IS NOT NULL AND started_at IS NOT NULL)::float8 AS avg_run_s,
              avg(extract(epoch FROM started_at - created_at)) FILTER (WHERE started_at IS NOT NULL)::float8 AS avg_wait_s,
              coalesce(sum(cost_usd), 0)::float8 AS cost,
              count(*) FILTER (WHERE "check"->>'checked' = 'true')::int AS checked,
              count(*) FILTER (WHERE "check"->>'checked' = 'true' AND "check"->>'ok' = 'true')::int AS passed
         FROM research_job WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2 ORDER BY 1, 2`,
      p,
    ),
    q(
      `SELECT ${DAY("created_at")} AS day, agent, model, count(*)::int AS turns,
              count(*) FILTER (WHERE error IS NOT NULL)::int AS errors,
              avg(duration_ms)::float8 AS avg_ms,
              coalesce(sum((usage->>'input')::float8), 0) AS input,
              coalesce(sum((usage->>'output')::float8), 0) AS output,
              coalesce(sum((usage->>'cacheRead')::float8), 0) AS cache_read,
              coalesce(sum((usage->>'cacheCreate')::float8), 0) AS cache_write
         FROM agent_log WHERE created_at >= $1 AND created_at < $2 GROUP BY 1, 2, 3 ORDER BY 1`,
      p,
    ),
  ]);

  // Backfill: files of a project's launch window (backfill_days of 15-minute slices ending at the
  // launch, or at now when incoming fetching is on) that ingest_log has as done.
  const now = Date.now();
  const STEP = 900_000;
  const backfills = await Promise.all(
    projects.map(async (pr) => {
      if (!pr.launched_at) return null;
      const total = num(pr.backfill_days) * 96;
      const endAt = incoming ? now : new Date(pr.launched_at as string).getTime();
      const end = new Date(Math.floor(endAt / STEP) * STEP);
      const start = new Date(end.getTime() - total * STEP);
      const [r] = await q(
        `SELECT count(*)::int AS done FROM ingest_log
          WHERE project_id = $1 AND file_time > $2 AND file_time <= $3 AND (status IN ('ok', 'missing') OR attempts >= 3)`,
        [pr.id, start, end],
      );
      const done = num(r?.done);
      return { state: pr.fetch_paused ? "paused" : total - done > 2 ? "running" : "done", filesDone: done, filesTotal: total };
    }),
  );

  const fresh = new Map(freshness.map((f) => [f.project_id as string, f]));
  const embed = new Map(embedRows.map((e) => [e.project_id as string, e]));
  const sumBy = (rows: Row[], id: string, key: string) => rows.filter((x) => x.project_id === id).reduce((a, x) => a + num(x[key]), 0);

  const projectsOut = projects.flatMap((pr, i) => {
    if (!pr.launched_at) return [];
    const id = pr.id as string;
    const lastOk = fresh.get(id)?.last_ok ? new Date(fresh.get(id)!.last_ok as string).getTime() : null;
    return [
      {
        id,
        name: pr.name as string,
        archived: !!pr.archived_at,
        filesOk: sumBy(ingestRows, id, "ok"),
        filesMissing: sumBy(ingestRows, id, "missing"),
        filesError: sumBy(ingestRows, id, "error"),
        filesRetried: sumBy(ingestRows, id, "retried"),
        articles: sumBy(articleRows, id, "kept"),
        duplicates: sumBy(articleRows, id, "dup"),
        dropped: sumBy(droppedRows, id, "n"),
        lagSeconds: lastOk == null ? null : Math.max(0, Math.round((now - lastOk) / 1000)),
        lastFileAt: lastOk == null ? null : new Date(lastOk).toISOString(),
        notDeduped: num(embed.get(id)?.not_deduped),
        notEmbedded: num(embed.get(id)?.not_embedded),
        backfill: backfills[i],
      },
    ];
  });

  const days: string[] = [];
  for (let i = 0; i < dayCount; i++) days.push(isoDay(new Date(p[0].getTime() + i * DAY_MS)));
  const sum = (rows: Row[], day: string, key: string, where?: (x: Row) => boolean) =>
    rows.filter((x) => x.day === day && (!where || where(x))).reduce((a, x) => a + num(x[key]), 0);

  const ingestDays = days.map((day) => ({
    day,
    ok: sum(ingestRows, day, "ok"),
    missing: sum(ingestRows, day, "missing"),
    error: sum(ingestRows, day, "error"),
    kept: sum(articleRows, day, "kept"),
    duplicates: sum(articleRows, day, "dup"),
    dropped: sum(droppedRows, day, "n"),
  }));

  const pipelineDays = days.map((day) => {
    const lb = labelDays.find((x) => x.day === day);
    return {
      day,
      storiesBuilt: sum(storyRows, day, "built"),
      labels: num(lb?.labels),
      confidence: lb?.confidence == null ? null : Number(lb.confidence),
      lowConfidence: num(lb?.low_conf),
      fired: sum(detectionDays, day, "n", (x) => x.outcome === "fired"),
      suppressed: sum(detectionDays, day, "n", (x) => x.outcome === "suppressed"),
    };
  });
  const suppressedByReason: Record<string, number> = {};
  const detectionsByKind: Record<string, { fired: number; suppressed: number }> = {};
  for (const d of detectionDays) {
    if (d.outcome === "suppressed") {
      const k = (d.reason as string) ?? "unknown";
      suppressedByReason[k] = (suppressedByReason[k] ?? 0) + num(d.n);
    }
    const k = d.kind as string;
    detectionsByKind[k] ??= { fired: 0, suppressed: 0 };
    if (d.outcome === "fired") detectionsByKind[k].fired += num(d.n);
    else if (d.outcome === "suppressed") detectionsByKind[k].suppressed += num(d.n);
  }
  const alertStatus: Record<string, number> = {};
  for (const a of alertDays) alertStatus[a.status as string] = (alertStatus[a.status as string] ?? 0) + num(a.n);

  const chat = chatDays.map(chatOut);
  const s0 = sessionRows[0];
  const spendDays = days.map((day) => ({
    day,
    chat: chat.filter((c) => c.day === day).reduce((a, c) => a + c.cost, 0),
    research: sum(jobDays, day, "cost", (x) => x.kind === "research"),
    project: sum(jobDays, day, "cost", (x) => x.kind === "project"),
  }));

  const byModel = new Map<string, { model: string; units: number; cost: number; input: number; output: number; cacheRead: number; cacheWrite: number }>();
  const add = (model: string, units: number, cost: number, i: number, o: number, cr: number, cw: number) => {
    const m = byModel.get(model) ?? { model, units: 0, cost: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    m.units += units;
    m.cost += cost;
    m.input += i;
    m.output += o;
    m.cacheRead += cr;
    m.cacheWrite += cw;
    byModel.set(model, m);
  };
  for (const c of chat) add(c.model ?? "unknown", c.turns, c.cost, c.input, c.output, c.cacheRead, c.cacheWrite);
  for (const j of jobDays) add(j.model as string, num(j.jobs), num(j.cost), num(j.input), num(j.output), num(j.cache_read), num(j.cache_write));
  for (const a of agentLogRows) add((a.model as string) ?? "unknown", num(a.turns), 0, num(a.input), num(a.output), num(a.cache_read), num(a.cache_write));

  return {
    range: { from, to, days: dayCount },
    generatedAt: new Date().toISOString(),
    days,
    ingest: { days: ingestDays, projects: projectsOut },
    pipeline: { days: pipelineDays, labelKinds: labelKinds.map((l) => ({ label: l.label as string, source: l.source as string, model: l.model_version as string | null, n: num(l.n) })), detectionsByKind, suppressedByReason, alertStatus },
    chat: {
      days: chat,
      sessions: { count: num(s0?.sessions), avgMessages: num(s0?.avg_messages), avgSpanSeconds: num(s0?.avg_span_s), maxSpanSeconds: num(s0?.max_span_s) },
    },
    jobs: {
      byStatus: jobRows.map((j) => ({
        kind: j.kind as string,
        status: j.status as string,
        jobs: num(j.jobs),
        avgRunSeconds: j.avg_run_s == null ? null : Number(j.avg_run_s),
        avgWaitSeconds: j.avg_wait_s == null ? null : Number(j.avg_wait_s),
        cost: num(j.cost),
        checked: num(j.checked),
        passed: num(j.passed),
      })),
    },
    spend: {
      days: spendDays,
      byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost || b.output - a.output),
      agentLog: agentLogRows.map((a) => ({
        agent: a.agent as string,
        model: a.model as string | null,
        turns: num(a.turns),
        errors: num(a.errors),
        avgSeconds: num(a.avg_ms) / 1000,
        input: num(a.input),
        output: num(a.output),
        cacheRead: num(a.cache_read),
        cacheWrite: num(a.cache_write),
      })),
    },
    notRecorded: [
      "Chat turn latency and retries: recorded only for turns after 2026-12-05 (latency_ms, attempts on chat_message); older turns are left out of those rows.",
      "Labelling latency and cost: article_label keeps no duration, token or cost figures.",
      "Setup-agent cost (agent_log): tokens and time are stored, dollars are not.",
      "Daily brief and report LLM spend: brief.usage has no rows in this range and report has no cost column.",
      "Per-file GDELT download and processing time: ingest_log keeps status and attempts, not durations.",
    ],
  };
}
