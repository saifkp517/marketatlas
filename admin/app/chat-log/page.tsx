import Link from "next/link";
import { getTurns, type ToolCall, type Turn } from "@/lib/chat-log";

export const dynamic = "force-dynamic";

const label = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";
const chartColor = "text-[#d8b4fe]";

const pretty = (s: string) => {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
};

function Call({ c }: { c: ToolCall }) {
  const chart = c.tool.startsWith("chart_");
  return (
    <details className="border border-line bg-surface-2">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[12.5px]">
        <span className={`font-mono ${chart ? chartColor : "text-fg"}`}>{c.tool}</span>
        <span className="min-w-0 truncate font-mono text-fg-3">{JSON.stringify(c.args)}</span>
        <span className="ml-auto font-mono text-fg-4 tabular-nums">
          {c.ms} ms{c.chars !== undefined ? ` · ${c.chars.toLocaleString("en-US")} chars` : ""}
          {c.truncated ? " · cut" : ""}
        </span>
        {c.error && <span className="w-full text-danger">{c.error}</span>}
      </summary>
      <pre className="max-h-[480px] overflow-auto border-t border-line px-3 py-2 font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap text-fg-2">
        {c.result !== undefined ? pretty(c.result) : c.error ? "(no result: the call failed)" : "(result not logged: this turn is older than the log)"}
      </pre>
    </details>
  );
}

function TurnCard({ t }: { t: Turn }) {
  const charts = t.trace.filter((c) => c.tool.startsWith("chart_")).map((c) => c.tool.slice(6));
  return (
    <article className="border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-3">
        <span className="font-mono tabular-nums">{t.at.slice(0, 19).replace("T", " ")} UTC</span>
        <Link href={`/chat-log?session=${t.sessionId}`} className="text-fg-2 underline decoration-line-strong underline-offset-2 hover:text-fg">
          {t.session}
        </Link>
        {t.project && <span>· {t.project}</span>}
        <span className="ml-auto font-mono text-fg-4">
          {t.model ?? "?"}
          {t.latencyMs !== null ? ` · ${(t.latencyMs / 1000).toFixed(1)} s` : ""}
          {t.costUsd !== null ? ` · $${t.costUsd.toFixed(4)}` : ""}
          {t.attempts && t.attempts > 1 ? ` · ${t.attempts} attempts` : ""}
          {t.checkOk === false ? " · check failed" : ""}
        </span>
      </div>

      <dl className="mt-4 grid gap-x-6 gap-y-1 text-[12.5px] sm:grid-cols-[110px_1fr]">
        <dt className={label}>Rule areas</dt>
        <dd className="font-mono text-fg-2">{t.areas?.join(", ") ?? "not logged"}</dd>
        <dt className={label}>Charts chosen</dt>
        <dd className={`font-mono ${charts.length ? chartColor : "text-fg-4"}`}>{charts.length ? charts.join(" → ") : "none"}</dd>
      </dl>

      <div className={`${label} mt-5`}>User</div>
      <p className="mt-1 text-[14px] whitespace-pre-wrap text-fg">{t.question ?? "(not found)"}</p>

      <div className={`${label} mt-5`}>Tool calls · {t.trace.length}</div>
      <div className="mt-2 grid gap-1.5">
        {t.trace.length ? t.trace.map((c, i) => <Call key={i} c={c} />) : <p className="text-[12.5px] text-fg-4">No tools called.</p>}
      </div>

      <details className="mt-5">
        <summary className={`${label} cursor-pointer`}>Reply · {t.answer.length.toLocaleString("en-US")} chars</summary>
        <p className="mt-2 text-[13.5px] leading-[1.6] whitespace-pre-wrap text-fg-2">{t.answer}</p>
      </details>
    </article>
  );
}

export default async function ChatLog({ searchParams }: { searchParams: Promise<{ [k: string]: string | string[] | undefined }> }) {
  const sp = await searchParams;
  const session = typeof sp.session === "string" ? sp.session : undefined;
  const charts = sp.charts === "1";
  const turns = await getTurns({ session, charts });
  const href = (o: { session?: string; charts?: boolean }) => {
    const p = new URLSearchParams();
    if (o.session) p.set("session", o.session);
    if (o.charts) p.set("charts", "1");
    const s = p.toString();
    return s ? `/chat-log?${s}` : "/chat-log";
  };
  const tab = (on: boolean) => `border px-3 py-1 ${on ? "border-line-strong text-fg" : "border-line text-fg-3 hover:text-fg"}`;

  return (
    <main className="mx-auto max-w-[1120px] px-4 py-8 sm:px-8 md:py-10">
      <header className="mb-6 border-b border-line pb-6">
        <Link href="/" className="text-[12px] text-fg-3 hover:text-fg">
          ← Admin
        </Link>
        <h1 className="mt-2 text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">Chat log</h1>
        <p className="mt-2 text-[14px] text-fg-3">
          Steward turns, newest 50: the message, the rule areas, the charts and tools it chose, and what each returned.
        </p>
      </header>
      <div className="mb-5 flex flex-wrap items-center gap-2 text-[12.5px]">
        <Link href={href({ session })} className={tab(!charts)}>
          All turns
        </Link>
        <Link href={href({ session, charts: true })} className={tab(charts)}>
          Turns with charts
        </Link>
        {session && (
          <Link href={href({ charts })} className="ml-2 text-fg-3 hover:text-fg">
            Showing one chat · show all ×
          </Link>
        )}
      </div>
      <div className="grid gap-4">
        {turns.length ? turns.map((t) => <TurnCard key={t.id} t={t} />) : <p className="text-[14px] text-fg-3">No turns logged yet.</p>}
      </div>
    </main>
  );
}
