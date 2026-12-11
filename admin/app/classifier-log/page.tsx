import Link from "next/link";
import { FILTERS, LOW_CONFIDENCE, getClassifiers, getCounts, getDecisions, type Decision, type Filter } from "@/lib/classifier-log";

export const dynamic = "force-dynamic";

const label = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";
const incidentColor = "text-[#fdba74]";

const pretty = (s: string) => {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
};

const FILTER_NAMES: Record<Filter, string> = {
  all: "All",
  incident: "Incidents",
  commentary: "Commentary",
  low: `Low confidence (< ${LOW_CONFIDENCE})`,
  failed: "Failed",
};

function Verdict({ d }: { d: Decision }) {
  if (d.error) return <span className="font-mono text-danger">failed</span>;
  const low = d.confidence !== null && d.confidence < LOW_CONFIDENCE;
  return (
    <span className="font-mono">
      <span className={d.label === "incident" ? incidentColor : "text-fg-2"}>{d.label}</span>
      <span className="text-fg-3"> · {d.reason}</span>
      <span className={low ? "text-fg-4" : "text-fg-3"}> · {d.confidence?.toFixed(2)}</span>
    </span>
  );
}

function Row({ d }: { d: Decision }) {
  const served = d.servedModel && d.servedModel !== d.modelVersion ? ` (served ${d.servedModel})` : "";
  return (
    <details className="border border-line bg-surface">
      <summary className="grid cursor-pointer gap-1 px-4 py-3 text-[13px] sm:grid-cols-[150px_1fr_auto] sm:gap-4">
        <span className="font-mono text-[12px] text-fg-4 tabular-nums">{d.at.slice(0, 19).replace("T", " ")}</span>
        <span className="min-w-0 text-fg">{d.headline}</span>
        <span className="text-[12.5px] sm:text-right">
          <Verdict d={d} />
        </span>
      </summary>
      <div className="grid gap-4 border-t border-line px-4 py-4">
        <dl className="grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-[110px_1fr]">
          <dt className={label}>Project</dt>
          <dd className="text-fg-2">{d.project ?? "(deleted)"}</dd>
          <dt className={label}>Classifier</dt>
          <dd className="font-mono text-fg-2">
            {d.classifier} · {d.modelVersion ?? "?"}
            {served}
          </dd>
          <dt className={label}>Latency</dt>
          <dd className="font-mono text-fg-2">{d.latencyMs !== null ? `${(d.latencyMs / 1000).toFixed(1)} s` : "?"}</dd>
          <dt className={label}>Articles</dt>
          <dd className="font-mono text-fg-2">{d.articles}{d.articles > 1 ? " (repeats of this headline share the label)" : ""}</dd>
          {d.error && (
            <>
              <dt className={label}>Error</dt>
              <dd className="font-mono text-danger">{d.error}</dd>
            </>
          )}
        </dl>
        <div>
          <div className={label}>Shown to the model</div>
          <pre className="mt-1 overflow-auto border border-line bg-surface-2 px-3 py-2 font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap text-fg-2">{d.prompt}</pre>
        </div>
        <div>
          <div className={label}>Reply</div>
          <pre className="mt-1 max-h-[320px] overflow-auto border border-line bg-surface-2 px-3 py-2 font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap text-fg-2">
            {d.reply !== null ? pretty(d.reply) : "(no reply)"}
          </pre>
        </div>
      </div>
    </details>
  );
}

export default async function ClassifierLog({ searchParams }: { searchParams: Promise<{ [k: string]: string | string[] | undefined }> }) {
  const sp = await searchParams;
  const filter = (FILTERS as readonly string[]).includes(String(sp.filter)) ? (sp.filter as Filter) : "all";
  const classifier = typeof sp.classifier === "string" ? sp.classifier : undefined;
  const [decisions, counts, classifiers] = await Promise.all([getDecisions({ filter, classifier }), getCounts(classifier), getClassifiers()]);

  const href = (o: { filter?: Filter; classifier?: string }) => {
    const p = new URLSearchParams();
    if (o.filter && o.filter !== "all") p.set("filter", o.filter);
    if (o.classifier) p.set("classifier", o.classifier);
    const s = p.toString();
    return s ? `/classifier-log?${s}` : "/classifier-log";
  };
  const tab = (on: boolean) => `border px-3 py-1 ${on ? "border-line-strong text-fg" : "border-line text-fg-3 hover:text-fg"}`;
  const stat = (name: string, n: number, cls = "text-fg") => (
    <div className="border border-line bg-surface px-4 py-3">
      <div className={label}>{name}</div>
      <div className={`mt-1 font-mono text-[22px] tabular-nums ${cls}`}>{n.toLocaleString("en-US")}</div>
    </div>
  );

  return (
    <main className="mx-auto max-w-[1120px] px-4 py-8 sm:px-8 md:py-10">
      <header className="mb-6 border-b border-line pb-6">
        <Link href="/" className="text-[12px] text-fg-3 hover:text-fg">
          ← Admin
        </Link>
        <h1 className="mt-2 text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">Classifier log</h1>
        <p className="mt-2 text-[14px] text-fg-3">
          Incident or commentary decisions, newest 100: each headline sent, what the model was shown and what it answered.
        </p>
      </header>

      <div className={`${label} mb-2`}>Last 7 days{classifier ? ` · ${classifier}` : ""}</div>
      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-5">
        {stat("Decisions", counts.total)}
        {stat("Incidents", counts.incident, incidentColor)}
        {stat("Commentary", counts.commentary, "text-fg-2")}
        {stat("Low confidence", counts.low, "text-fg-3")}
        {stat("Failed", counts.failed, counts.failed ? "text-danger" : "text-fg-3")}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-[12.5px]">
        {FILTERS.map((f) => (
          <Link key={f} href={href({ filter: f, classifier })} className={tab(filter === f)}>
            {FILTER_NAMES[f]}
          </Link>
        ))}
      </div>
      {classifiers.length > 1 && (
        <div className="mb-5 flex flex-wrap items-center gap-2 text-[12.5px]">
          <Link href={href({ filter })} className={tab(!classifier)}>
            Every classifier
          </Link>
          {classifiers.map((c) => (
            <Link key={c} href={href({ filter, classifier: c })} className={`font-mono ${tab(classifier === c)}`}>
              {c}
            </Link>
          ))}
        </div>
      )}

      <div className="grid gap-1.5">
        {decisions.length ? decisions.map((d) => <Row key={d.id} d={d} />) : <p className="text-[14px] text-fg-3">No decisions logged yet.</p>}
      </div>
    </main>
  );
}
