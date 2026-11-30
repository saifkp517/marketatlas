"use client";

import Link from "next/link";
import { Download } from "lucide-react";
import { Empty, SectionLabel, TrendBadge } from "@/components/intel";
import { apiUrl } from "@/lib/auth-client";
import { dayLabel, intelPath, spanLabel, useIntel, type Storyline } from "@/lib/intel";
import { mono, textLink } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function StorylinesPage() {
  return <ProjectFrame>{(ctx) => <Storylines {...ctx} />}</ProjectFrame>;
}

const COLS = "md:grid-cols-[minmax(0,1fr)_88px_88px_112px]";

// Every live storyline with incidents: escalating first, then new, then by the 7-day count.
function Storylines({ orgId, project, base }: ProjectContext) {
  const { data, error } = useIntel<Storyline[]>(orgId, `/projects/${project.id}/storylines`);
  const asOf = data?.find((l) => l.day)?.day;

  return (
    <section>
      <SectionLabel
        action={
          <a href={`${apiUrl}${intelPath(orgId, project.id)}/incidents.csv`} className={`${textLink} inline-flex items-center gap-1.5`}>
            <Download size={14} strokeWidth={1.5} aria-hidden />
            Incidents CSV
          </a>
        }
      >
        {data ? `${data.length} top stories` : "Top stories"}
        {asOf && ` · counts as of ${dayLabel(asOf)}`}
      </SectionLabel>

      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      ) : !data ? null : !data.length ? (
        <Empty>No top stories yet. They form once two related incidents are reported.</Empty>
      ) : (
        <div className="border-y border-line">
          <div className={`hidden gap-4 border-b border-line py-2.5 pr-2 pl-3 md:grid ${COLS}`}>
            <span className={mono}>Story</span>
            <span className={`${mono} text-right`}>7 days</span>
            <span className={`${mono} text-right`}>Incidents</span>
            <span className={`${mono} text-right`}>Trend</span>
          </div>
          <ul className="divide-y divide-line">
            {data.map((l) => (
              <Row key={l.id} line={l} href={`${base}/top-stories/${l.id}`} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Row({ line: l, href }: { line: Storyline; href: string }) {
  return (
    <li>
      <Link href={href} className={`grid gap-x-4 gap-y-2 py-4 pr-2 pl-3 transition-colors hover:bg-surface-2 ${COLS}`}>
        <span className="min-w-0">
          <span className="block text-[15px] leading-snug text-fg">{l.title}</span>
          <span className="mt-1 block text-[12px] text-fg-4">
            {spanLabel(l.firstSeen, l.lastSeen)}
            {l.commentary > 0 && ` · ${l.commentary} commentary`}
          </span>
          {l.summary && <span className="mt-2 line-clamp-2 block text-[13px] leading-relaxed text-fg-3">{strip(l.summary)}</span>}
        </span>
        <Num value={l.n7} label="7 days" />
        <Num value={l.incidents} label="Incidents" />
        <span className="flex items-start md:justify-end">
          <TrendBadge trend={l.trend} />
        </span>
      </Link>
    </li>
  );
}

function Num({ value, label }: { value: number | null; label: string }) {
  return (
    <span className="flex items-baseline gap-2 md:block md:text-right">
      <span className="font-mono text-[15px] text-fg tabular-nums">{value ?? "–"}</span>
      <span className={`${mono} md:hidden`}>{label}</span>
    </span>
  );
}

// The list shows the summary as plain text; citations are on the storyline page.
const strip = (text: string) => text.replace(/\s*\[\d+\]/g, "");
