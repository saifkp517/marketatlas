"use client";

import { useState } from "react";
import { AlertEntry, Empty, Loading, Readout, SectionLabel } from "@/components/intel";
import { dayLabel, useIntel, type AlertDay } from "@/lib/intel";
import { mono } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function AlertsPage() {
  return <ProjectFrame>{(ctx) => <Alerts {...ctx} />}</ProjectFrame>;
}

type Show = "all" | "fired" | "suppressed";
const SHOWS: { id: Show; label: string }[] = [
  { id: "all", label: "All" },
  { id: "fired", label: "Fired" },
  { id: "suppressed", label: "Suppressed" },
];
const SHOWN = 5;

// What alerting did on each day, newest first: every alert that fired and every would-be alert a
// gate dropped, with the reason. The days are saved once each night and never changed.
function Alerts({ orgId, project, base }: ProjectContext) {
  const { data, error } = useIntel<AlertDay[]>(orgId, `/projects/${project.id}/alerts`);
  const [show, setShow] = useState<Show>("all");
  const days = data ? [...data].reverse() : [];
  const fired = days.reduce((n, d) => n + d.fired, 0);
  const suppressed = days.reduce((n, d) => n + d.suppressed, 0);

  return (
    <section>
      <SectionLabel
        action={
          <div role="group" aria-label="Show" className="flex gap-1">
            {SHOWS.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={show === s.id}
                onClick={() => setShow(s.id)}
                className={`rounded-md px-2.5 py-1 text-[12.5px] transition-colors ${show === s.id ? "bg-surface-3 text-fg" : "text-fg-4 hover:bg-surface-2 hover:text-fg-2"}`}
              >
                {s.label}
              </button>
            ))}
          </div>
        }
      >
        {data ? `Alerts by day · ${days.length} ${days.length === 1 ? "day" : "days"}` : "Alerts by day"}
      </SectionLabel>

      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : !data ? (
        <Loading what="Loading alerts" />
      ) : !days.length ? (
        <Empty>No alert days saved yet. One row is written each night.</Empty>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-3 gap-3">
            <Readout label="Fired" value={fired} hint="alerts sent" />
            <Readout label="Suppressed" value={suppressed} hint="dropped by a gate" />
            <Readout label="Days" value={days.length} hint={`${dayLabel(days[days.length - 1].day, false)} – ${dayLabel(days[0].day)}`} />
          </div>
          <div className="overflow-hidden rounded-xl border border-line bg-surface-2">
            {days.map((d) => (
              <Day key={d.day} day={d} show={show} base={base} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Day({ day: d, show, base }: { day: AlertDay; show: Show; base: string }) {
  const [all, setAll] = useState(false);
  const entries = d.alerts.filter((a) => show === "all" || a.outcome === show);
  const shown = all ? entries : entries.slice(0, SHOWN);
  if (show !== "all" && !entries.length) return null;
  return (
    <div className="grid gap-x-6 border-b border-line/60 px-4 py-4 last:border-b-0 md:grid-cols-[96px_minmax(0,1fr)]">
      <p className={`${mono} pt-0.5 md:pl-1`}>{dayLabel(d.day, false)}</p>
      <div className="min-w-0">
        <p className="font-mono text-[12px] text-fg-3 tabular-nums">
          <span className={d.fired ? "text-amber" : ""}>{d.fired} fired</span> · {d.suppressed} suppressed
        </p>
        {entries.length ? (
          <ul className="mt-1 divide-y divide-line/60">
            {shown.map((a, i) => (
              <AlertEntry
                key={`${a.sliceTs}-${a.storyId}-${i}`}
                alert={a}
                storyHref={a.storyId ? `${base}/stories/${a.storyId}` : undefined}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[13px] text-fg-4">Quiet day.</p>
        )}
        {entries.length > SHOWN && (
          <button type="button" onClick={() => setAll(!all)} className="mt-1 text-[13px] text-fg-4 transition-colors hover:text-fg-2" aria-expanded={all}>
            {all ? "Show fewer" : `${entries.length - SHOWN} more`}
          </button>
        )}
      </div>
    </div>
  );
}
