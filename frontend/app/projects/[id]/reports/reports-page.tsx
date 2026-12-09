"use client";

import { useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Empty, Loading, Readout, SectionLabel } from "@/components/intel";
import { api } from "@/lib/auth-client";
import { agoLabel as ago, dayLabel, useIntel } from "@/lib/intel";
import { cardPad, input, mono, outlined, solid, textLink } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function ReportsPage() {
  return <ProjectFrame>{(ctx) => <Reports {...ctx} />}</ProjectFrame>;
}

type Row = { id: string; kind: "weekly" | "custom"; windowFrom: string; windowTo: string; createdAt: string };
type Flagged = { now: number; before: number; flag: string };
type Payload = {
  window: { from: string; to: string };
  comparison: { from: string; to: string } | null;
  headline: {
    headlines: Flagged;
    incidents: Flagged;
    topCountry: { now: { name: string; share: number } | null; before: { name: string; share: number } | null; flag: string | null };
  };
  spikes: { flag: string | null; spikes: Spike[]; drops: Spike[] };
  stories: {
    id: string;
    title: string;
    headlines: number;
    publishers: number;
    inSpike: number;
    firstAt: string;
    lastAt: string;
    summary: string | null;
    sources: { title: string; url: string; source: string; at: string }[];
  }[];
  who: { headlines: number | null; entities: { name: string; type: string; headlines: number; before: number }[]; pairs: { a: string; b: string; together: number }[] };
  where: { headlines: number | null; countries: { name: string; mentions: number; share: number; events: number; eventShare: number }[]; rising: { name: string; kind: string; now: number; before: number }[] };
  incidents: { at: string; source: string; title: string }[];
  rightNow: { asOf: string; moment: { activeStories: number; allHeadlines24h: number }; stories: { id: string; title: string; h24: number; publishers: number; quadrant: string }[] } | null;
  notes: string[];
  overview?: string | null;
};
type Spike = { from: string; to: string; peakZ: number; observed: number; expected: number; strength: string };

const pct = (x: number | undefined | null) => (x === undefined || x === null ? "—" : `${Math.round(x * 100)}%`);
const time = (iso: string) => {
  const d = new Date(iso);
  return `${dayLabel(d.toISOString(), false)} ${d.toISOString().slice(11, 16)}`;
};
const span = (from: string, to: string) => `${dayLabel(from, false)} – ${dayLabel(to)}`;
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

// Stored reports, newest first: a weekly one is written every day, custom ones on request (here or in chat).
function Reports({ orgId, project, readOnly }: ProjectContext) {
  const path = `/projects/${project.id}/reports`;
  const { data, error, reload } = useIntel<Row[]>(orgId, path);
  const [open, setOpen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  if (open) return <ReportView orgId={orgId} path={`${path}/${open}`} onBack={() => setOpen(null)} />;

  return (
    <section>
      <SectionLabel
        action={
          !readOnly && (
            <button type="button" className={outlined} onClick={() => setPicking((v) => !v)}>
              New report
            </button>
          )
        }
      >
        {data ? `Reports · ${data.length}` : "Reports"}
      </SectionLabel>

      {picking && (
        <NewReport
          orgId={orgId}
          path={path}
          onDone={(id) => {
            setPicking(false);
            reload();
            setOpen(id);
          }}
        />
      )}

      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : !data ? (
        <Loading what="Loading reports" />
      ) : !data.length ? (
        <Empty>No reports yet. A weekly report is written every day, or make one for any period.</Empty>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface-2">
          {data.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setOpen(r.id)}
              className="flex w-full items-center gap-4 border-b border-line px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-surface-3"
            >
              <span className={`${mono} w-16 shrink-0`}>{r.kind}</span>
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg">{span(r.windowFrom, r.windowTo)}</span>
              <span className="shrink-0 text-[12px] text-fg-4">{ago(r.createdAt)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function NewReport({ orgId, path, onDone }: { orgId: string; path: string; onDone: (id: string) => void }) {
  const [from, setFrom] = useState(daysAgo(7));
  const [to, setTo] = useState(today());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setErr(null);
    // "to" is a day: include all of it
    const end = new Date(`${to}T00:00:00Z`).getTime() + 864e5;
    const { data, error } = await api<Row>(`/api/workspaces/${orgId}${path}`, {
      method: "POST",
      body: { from: `${from}T00:00:00Z`, to: new Date(end).toISOString() },
    });
    setBusy(false);
    if (error) setErr(error.message);
    else if (data) onDone(data.id);
  }

  return (
    <div className={`${cardPad} mb-4 flex flex-wrap items-end gap-3`}>
      <label className="flex flex-col gap-1.5">
        <span className={mono}>From</span>
        <input type="date" className={input} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={mono}>To</span>
        <input type="date" className={input} value={to} min={from} onChange={(e) => setTo(e.target.value)} />
      </label>
      <button type="button" className={solid} disabled={busy || !from || !to || from > to} onClick={make}>
        {busy ? "Writing report…" : "Make report"}
      </button>
      {busy && <span className="text-[12px] text-fg-4">Takes up to a minute.</span>}
      {err && (
        <p role="alert" className="w-full text-[13px] text-danger">
          {err}
        </p>
      )}
    </div>
  );
}

function ReportView({ orgId, path, onBack }: { orgId: string; path: string; onBack: () => void }) {
  const { data, error } = useIntel<Row & { payload: Payload }>(orgId, path);
  if (error)
    return (
      <p role="alert" className="text-[13px] text-danger">
        {error}
      </p>
    );
  if (!data) return <Loading what="Loading report" />;
  const p = data.payload;
  const h = p.headline;

  return (
    <article className="space-y-8">
      <div>
        <button type="button" onClick={onBack} className={`${textLink} mb-3 inline-flex items-center gap-1.5`}>
          <ArrowLeft className="size-3.5" /> All reports
        </button>
        <h2 className="text-[18px] font-medium text-fg">
          {data.kind === "weekly" ? "Weekly report" : "Report"} · {span(p.window.from, p.window.to)}
        </h2>
        <p className="mt-1 text-[12.5px] text-fg-4">
          {p.comparison ? `Compared with ${span(p.comparison.from, p.comparison.to)}. ` : ""}Written {ago(data.createdAt)}.
        </p>
      </div>

      {p.overview && (
        <div className="rounded-xl border border-line bg-surface-2 p-4 text-[14px] leading-relaxed text-fg">
          {p.overview}
        </div>
      )}

      <Section n={1} title="Headline numbers">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Readout label="Headlines" value={h.headlines.now} hint={`before ${h.headlines.before} · ${h.headlines.flag}`} />
          <Readout label="New incidents" value={h.incidents.now} hint={`before ${h.incidents.before} · ${h.incidents.flag}`} />
          <Readout
            label="Top country"
            value={h.topCountry.now ? pct(h.topCountry.now.share) : "—"}
            hint={`${h.topCountry.now?.name ?? "none"} · before ${h.topCountry.before ? `${h.topCountry.before.name} ${pct(h.topCountry.before.share)}` : "—"} · ${h.topCountry.flag ?? "—"}`}
          />
        </div>
      </Section>

      <Section n={2} title="Spikes">
        {p.spikes.spikes.length ? (
          <Table
            head={["Hours (UTC)", "Headlines", "Expected", "Peak z", "Strength"]}
            rows={p.spikes.spikes.map((s) => [`${time(s.from)} – ${time(s.to).slice(-5)}`, s.observed, s.expected, s.peakZ, s.strength])}
          />
        ) : (
          <Empty>No spikes in this window.</Empty>
        )}
      </Section>

      <Section n={3} title="Stories behind the top spike">
        {p.stories.length ? (
          <div className="space-y-3">
            {p.stories.map((s) => (
              <div key={s.id} className={cardPad}>
                <p className="text-[14px] font-medium text-fg">{s.title}</p>
                <p className="mt-1 font-mono text-[11.5px] text-fg-4 tabular-nums">
                  {s.headlines} headlines · {s.publishers} outlets · {s.inSpike} in the spike · {time(s.firstAt)} – {time(s.lastAt)}
                </p>
                {s.summary && <p className="mt-2.5 text-[13.5px] leading-relaxed text-fg-2">{s.summary}</p>}
                {s.sources.length > 0 && (
                  <ul className="mt-2.5 space-y-1">
                    {s.sources.slice(0, 3).map((x) => (
                      <li key={x.url} className="truncate text-[12.5px]">
                        <a href={x.url} target="_blank" rel="noreferrer" className={textLink}>
                          {x.source}: {x.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Empty>No spike, so no stories behind one.</Empty>
        )}
      </Section>

      <Section n={4} title="Who is in the news">
        <div className="grid gap-4 lg:grid-cols-2">
          <Table head={["Name", "Now", "Before"]} rows={p.who.entities.slice(0, 10).map((e) => [e.name, e.headlines, e.before])} />
          <Table head={["Named together", "Headlines"]} rows={p.who.pairs.map((x) => [`${x.a} + ${x.b}`, x.together])} />
        </div>
      </Section>

      <Section n={5} title="Where">
        <Table
          head={["Country", "Headlines", "Share", "Events share"]}
          rows={p.where.countries.map((c) => [c.name, c.mentions, pct(c.share), pct(c.eventShare)])}
        />
        {p.where.rising.length > 0 && (
          <p className="mt-2 text-[12.5px] text-fg-3">Rising vs before: {p.where.rising.map((r) => `${r.name} (${r.before} → ${r.now})`).join(", ")}</p>
        )}
      </Section>

      <Section n={6} title="Incidents">
        {p.incidents.length ? (
          <Table head={["When (UTC)", "Outlet", "Headline"]} rows={p.incidents.map((i) => [time(i.at), i.source, i.title])} />
        ) : (
          <Empty>No incident headlines in this window.</Empty>
        )}
      </Section>

      <Section n={7} title="Right now · last 24h">
        {p.rightNow ? (
          <>
            <p className="mb-2 text-[12.5px] text-fg-3">
              As of {time(p.rightNow.asOf)}: {p.rightNow.moment.allHeadlines24h} headlines in 24h, {p.rightNow.moment.activeStories} active stories.
            </p>
            {p.rightNow.stories.length > 0 && (
              <Table head={["Story", "24h", "Outlets", "Position"]} rows={p.rightNow.stories.map((s) => [s.title, s.h24, s.publishers, s.quadrant])} />
            )}
          </>
        ) : (
          <Empty>Not available.</Empty>
        )}
      </Section>

      <footer className="border-t border-line pt-4">
        <p className={`${mono} mb-2`}>Notes on the data</p>
        <ul className="space-y-1 text-[12px] leading-relaxed text-fg-4">
          {p.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </footer>
    </article>
  );
}

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section>
      <SectionLabel>
        {n} · {title}
      </SectionLabel>
      {children}
    </section>
  );
}

const num = (c: ReactNode) => typeof c === "number" || (typeof c === "string" && /^[\d.,%—-]+$/.test(c));

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface-2">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-line">
            {head.map((x, i) => (
              <th key={x} className={`${mono} px-4 py-2.5 font-normal ${num(rows[0]?.[i]) ? "text-right" : "text-left"}`}>
                {x}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, j) => (
            <tr key={j} className="border-b border-line last:border-b-0">
              {r.map((c, i) => (
                <td key={i} className={`px-4 py-2 ${num(c) ? "text-right font-mono tabular-nums text-fg-2" : i ? "text-fg-2" : "text-fg"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
