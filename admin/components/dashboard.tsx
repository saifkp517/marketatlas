"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Bars, ChartCard, Lines, Section, Table, Tile, type Series } from "@/components/charts";
import { Compare as CompareView } from "@/components/compare";
import { Seg } from "@/components/seg";
import { CAT, NEUTRAL, SIGNAL, mono } from "@/lib/ui";
import { duration, int, modelName, pct, shortDay, tokens, total, usd, type Benchmarks, type Compare } from "@/lib/types";

/** A model keeps its colour: Haiku blue, Sonnet orange, anything else the next slots. */
export function modelColor(model: string | null, all: (string | null)[]) {
  const fam = (m: string | null) => (m?.includes("haiku") ? 0 : m?.includes("sonnet") ? 1 : 2);
  const others = all.filter((m) => fam(m) === 2).sort();
  return fam(model) < 2 ? CAT[fam(model)] : CAT[Math.min(2 + others.indexOf(model), 7)];
}

export function Dashboard({ b, compare, end }: { b: Benchmarks; compare: Compare; end: string }) {
  const projects = b.ingest.projects.filter((p) => !p.archived);
  const files = b.ingest.days.reduce((a, d) => ({ ok: a.ok + d.ok, missing: a.missing + d.missing, error: a.error + d.error }), { ok: 0, missing: 0, error: 0 });
  const lag = projects.reduce<number | null>((m, p) => (p.lagSeconds == null ? m : Math.max(m ?? 0, p.lagSeconds)), null);
  const chat = total(b.chat.days);
  const chatCost = chat.cost;
  const jobCost = b.jobs.byStatus.reduce((a, j) => a + j.cost, 0);
  const spend = chatCost + jobCost;
  const s = b.chat.sessions;

  return (
    <>
      <div className="grid grid-cols-2 gap-px border border-line bg-line md:grid-cols-5">
        <Tile label="Files processed" value={int(files.ok)} hint={`${int(files.missing)} missing · ${int(files.error)} failed`} />
        <Tile label="Ingestion lag" value={duration(lag)} hint={lag == null ? "no files yet" : `newest file ${shortTime(projects.map((p) => p.lastFileAt).sort().at(-1))}`} />
        <Tile label="Chat sessions" value={int(s.count)} hint={`${s.avgMessages.toFixed(1)} messages each`} />
        <Tile label="LLM spend" value={usd(spend)} hint={`chat ${usd(chatCost)} · jobs ${usd(jobCost)}`} />
        <Tile label="Tool time per turn" value={chat.turns ? duration(chat.toolMs / chat.turns / 1000) : "–"} hint={`${int(chat.turns)} turns · latency not recorded`} />
      </div>

      <Ingestion b={b} />
      <Pipeline b={b} />
      <Chat b={b} compare={compare} end={end} />
      <Spend b={b} />

      <Section title="Not recorded" note="No table stores these, so they are not shown.">
        <ul className="list-disc space-y-1 pl-5 text-[12.5px] text-fg-3">
          {b.notRecorded.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <p className="mt-4 text-[12px] text-fg-4">Updated {b.generatedAt.slice(0, 16).replace("T", " ")} UTC.</p>
      </Section>
    </>
  );
}

function shortTime(iso?: string | null) {
  if (!iso) return "–";
  const d = new Date(iso);
  return `${shortDay(iso.slice(0, 10))} ${d.toISOString().slice(11, 16)} UTC`;
}

const fmtInt = (v: number) => int(v);

// ---------- 1. Ingestion ----------

function Ingestion({ b }: { b: Benchmarks }) {
  const d = b.ingest.days.map((x) => ({ ...x, unique: x.kept - x.duplicates }));
  const filesSeries: Series[] = [
    { key: "ok", label: "Processed", color: CAT[0] },
    { key: "missing", label: "Missing on GDELT", color: NEUTRAL },
    { key: "error", label: "Failed", color: SIGNAL },
  ];
  const artSeries: Series[] = [
    { key: "unique", label: "Kept", color: CAT[0] },
    { key: "duplicates", label: "Near-copies", color: CAT[1] },
    { key: "dropped", label: "Dropped by filters", color: NEUTRAL },
  ];
  return (
    <Section title="GDELT ingestion" note="15-minute files per day, by the slice they cover.">
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Files per day" series={filesSeries} data={d} format={fmtInt} empty={!d.some((x) => x.ok + x.missing + x.error)}>
          <Bars data={d} series={filesSeries} format={fmtInt} />
        </ChartCard>
        <ChartCard title="Articles per day" series={artSeries} data={d} format={fmtInt} empty={!d.some((x) => x.kept + x.dropped)}>
          <Bars data={d} series={artSeries} format={fmtInt} />
        </ChartCard>
      </div>
      <div className="mt-4">
        <Table
          head={[
            { label: "Project" },
            { label: "Files ok", num: true },
            { label: "Missing", num: true },
            { label: "Failed", num: true },
            { label: "Retried", num: true },
            { label: "Articles", num: true },
            { label: "Near-copies", num: true },
            { label: "Lag", num: true },
            { label: "Backfill" },
          ]}
          rows={b.ingest.projects
            .filter((p) => !p.archived)
            .map((p) => [
              p.name,
              int(p.filesOk),
              int(p.filesMissing),
              int(p.filesError),
              int(p.filesRetried),
              int(p.articles),
              `${int(p.duplicates)} (${pct(p.duplicates, p.articles)})`,
              duration(p.lagSeconds),
              p.backfill ? `${int(p.backfill.filesDone)}/${int(p.backfill.filesTotal)} · ${p.backfill.state}` : "–",
            ])}
        />
        <p className="mt-2 text-[12px] text-fg-4">
          Lag = now minus the newest processed file. Backfill = files of the launch window (backfill_days before launch) that ingest_log has as done; a replay project ingests after its launch, so it shows little here.
        </p>
      </div>
    </Section>
  );
}

// ---------- 2. Pipeline ----------

function Pipeline({ b }: { b: Benchmarks }) {
  const d = b.pipeline.days;
  const work: Series[] = [
    { key: "labels", label: "Headline labels", color: CAT[0] },
    { key: "storiesBuilt", label: "Stories built", color: CAT[1] },
  ];
  const det: Series[] = [
    { key: "fired", label: "Fired", color: CAT[0] },
    { key: "suppressed", label: "Suppressed", color: NEUTRAL },
  ];
  const labels = d.reduce((a, x) => a + x.labels, 0);
  const low = d.reduce((a, x) => a + x.lowConfidence, 0);
  const conf = labels ? d.reduce((a, x) => a + (x.confidence ?? 0) * x.labels, 0) / labels : null;
  const reasons = Object.entries(b.pipeline.suppressedByReason).sort((x, y) => y[1] - x[1]);
  const kinds = Object.entries(b.pipeline.detectionsByKind);
  const alerts = Object.entries(b.pipeline.alertStatus);
  const models = [...new Set(b.pipeline.labelKinds.map((l) => `${l.model ?? "unknown"} (${l.source})`))];
  return (
    <Section title="Pipeline" note="Labelling, story building and burst alerts.">
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Headline labels and stories built per day" series={work} data={d} format={fmtInt} empty={!d.some((x) => x.labels + x.storiesBuilt)}>
          <Bars data={d} series={work} format={fmtInt} stacked={false} />
        </ChartCard>
        <ChartCard title="Burst detections per day" series={det} data={d} format={fmtInt} empty={!d.some((x) => x.fired + x.suppressed)}>
          <Bars data={d} series={det} format={fmtInt} />
        </ChartCard>
      </div>
      <dl className="mt-4 grid gap-x-8 gap-y-3 text-[12.5px] sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Labelling">
          {int(labels)} labels{conf != null && ` · mean confidence ${conf.toFixed(2)}`}
          {labels > 0 && ` · ${int(low)} below 0.7`}
          {models.length > 0 && <span className="block text-fg-4">{models.join(", ")}</span>}
        </Fact>
        <Fact label="Detections">
          {kinds.length ? kinds.map(([k, v]) => `${k}: ${v.fired} fired, ${v.suppressed} suppressed`).join(" · ") : "none"}
        </Fact>
        <Fact label="Suppressed because">
          {reasons.length ? reasons.map(([r, n]) => `${r.replaceAll("_", " ")} ${n}`).join(" · ") : "nothing suppressed"}
        </Fact>
        <Fact label="Alerts delivered">{alerts.length ? alerts.map(([s, n]) => `${s} ${n}`).join(" · ") : "none"}</Fact>
      </dl>
      <p className="mt-3 text-[12px] text-fg-4">
        Headline labels (article_label) and stories are counted on the day the pipeline wrote them; detections on the 15-minute slice they cover.
      </p>
    </Section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className={mono}>{label}</dt>
      <dd className="mt-1.5 text-fg-2">{children}</dd>
    </div>
  );
}

// ---------- 3. Chat ----------

type Metric = "input" | "output" | "cacheRead" | "cacheWrite" | "cost" | "toolCalls";
const METRICS: { id: Metric; label: string; title: string; fmt: (v: number) => string }[] = [
  { id: "input", label: "Input", title: "Input tokens per turn", fmt: tokens },
  { id: "output", label: "Output", title: "Output tokens per turn", fmt: tokens },
  { id: "cacheRead", label: "Cache read", title: "Cache-read tokens per turn", fmt: tokens },
  { id: "cacheWrite", label: "Cache write", title: "Cache-write tokens per turn", fmt: tokens },
  { id: "cost", label: "Cost", title: "Cost per turn", fmt: usd },
  { id: "toolCalls", label: "Tool calls", title: "Tool calls per turn", fmt: (v) => v.toFixed(1) },
];

function Chat({ b, compare, end }: { b: Benchmarks; compare: Compare; end: string }) {
  const [metric, setMetric] = useState<Metric>("output");
  const m = METRICS.find((x) => x.id === metric)!;
  const models = useMemo(() => [...new Set(b.chat.days.map((r) => r.model))], [b.chat.days]);
  const series: Series[] = models.map((x) => ({ key: x ?? "unknown", label: modelName(x), color: modelColor(x, models) }));
  const rows = b.days.map((day) => {
    const row: Record<string, string | number | null> = { day };
    for (const x of models) {
      const r = b.chat.days.find((c) => c.day === day && c.model === x);
      row[x ?? "unknown"] = r && r.turns ? r[metric] / r.turns : null;
    }
    return row;
  });
  const t = total(b.chat.days);
  const s = b.chat.sessions;
  return (
    <Section title="Chat and agents" note="Steward turns (chat_message) and background jobs (research_job).">
      <div className="grid grid-cols-2 gap-px border border-line bg-line md:grid-cols-5">
        <Tile label="Turns" value={int(t.turns)} hint={`${s.count} sessions`} />
        <Tile label="Avg session length" value={duration(s.avgSpanSeconds)} hint={`longest ${duration(s.maxSpanSeconds)}`} />
        <Tile label="Citation check" value={pct(t.passed, t.checked)} hint={`${t.passed} of ${t.checked} checked turns pass`} />
        <Tile label="Tool calls / turn" value={t.turns ? (t.toolCalls / t.turns).toFixed(1) : "–"} hint={`${t.toolErrors} failed calls`} />
        <Tile label="Cost / turn" value={t.turns ? usd(t.cost / t.turns) : "–"} hint={`${usd(t.cost)} total`} />
      </div>

      <div className="mt-4">
        <ChartCard
          title={`${m.title}, by model`}
          series={series}
          data={rows}
          format={m.fmt}
          empty={!b.chat.days.length}
          controls={<Seg label="Metric" value={metric} onChange={setMetric} options={METRICS.map((x) => ({ id: x.id, label: x.label }))} />}
        >
          <Lines data={rows} series={series} format={m.fmt} />
        </ChartCard>
        <p className="mt-2 text-[12px] text-fg-4">Daily average over that day&apos;s turns; a gap is a day with no turns on that model.</p>
      </div>

      <CompareView key={`${compare.a.from}${compare.a.to}${compare.b.from}${compare.b.to}`} data={compare} end={end} />

      <h3 className="mt-8 mb-3 text-[13.5px] text-fg">Background jobs</h3>
      <Table
        head={[{ label: "Kind" }, { label: "Status" }, { label: "Jobs", num: true }, { label: "Queue wait", num: true }, { label: "Run time", num: true }, { label: "Cost", num: true }, { label: "Citation check", num: true }]}
        rows={b.jobs.byStatus.map((j) => [
          j.kind === "project" ? "Project draft" : "Research",
          j.status,
          int(j.jobs),
          duration(j.avgWaitSeconds),
          duration(j.avgRunSeconds),
          usd(j.cost),
          j.checked ? `${j.passed}/${j.checked}` : "–",
        ])}
      />
    </Section>
  );
}

// ---------- 4. LLM spend ----------

function Spend({ b }: { b: Benchmarks }) {
  const series: Series[] = [
    { key: "chat", label: "Chat", color: CAT[0] },
    { key: "research", label: "Research jobs", color: CAT[1] },
    { key: "project", label: "Project drafts", color: CAT[2] },
  ];
  const agents = new Map<string, { agent: string; model: string | null; turns: number; errors: number; sec: number; input: number; output: number; cache: number }>();
  for (const a of b.spend.agentLog) {
    const k = `${a.agent}:${a.model}`;
    const x = agents.get(k) ?? { agent: a.agent, model: a.model, turns: 0, errors: 0, sec: 0, input: 0, output: 0, cache: 0 };
    x.turns += a.turns;
    x.errors += a.errors;
    x.sec += a.avgSeconds * a.turns;
    x.input += a.input;
    x.output += a.output;
    x.cache += a.cacheRead + a.cacheWrite;
    agents.set(k, x);
  }
  return (
    <Section title="LLM spend" note="Dollars exist for chat turns and background jobs; other features record tokens only.">
      <ChartCard title="Cost per day, by feature" series={series} data={b.spend.days} format={usd} empty={!b.spend.days.some((d) => d.chat + d.research + d.project)}>
        <Bars data={b.spend.days} series={series} format={usd} />
      </ChartCard>
      <div className="mt-4 space-y-4">
        <Table
          head={[{ label: "Model" }, { label: "Calls", num: true }, { label: "Input", num: true }, { label: "Output", num: true }, { label: "Cache", num: true }, { label: "Cost", num: true }]}
          rows={b.spend.byModel.map((m) => [modelName(m.model), int(m.units), tokens(m.input), tokens(m.output), tokens(m.cacheRead + m.cacheWrite), m.cost ? usd(m.cost) : "not recorded"])}
        />
        <Table
          head={[{ label: "Setup / research agent" }, { label: "Turns", num: true }, { label: "Avg time", num: true }, { label: "Output", num: true }, { label: "Cache", num: true }]}
          rows={[...agents.values()].map((a) => [`${a.agent} · ${modelName(a.model)}`, `${a.turns}${a.errors ? ` (${a.errors} failed)` : ""}`, duration(a.turns ? a.sec / a.turns : null), tokens(a.output), tokens(a.cache)])}
        />
      </div>
      <p className="mt-2 text-[12px] text-fg-4">Cache = read plus write. Calls = chat turns, jobs and agent_log turns; cost covers chat turns and jobs only (agent_log has tokens, no dollars).</p>
    </Section>
  );
}
