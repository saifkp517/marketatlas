"use client";

import { Download, RotateCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { HeadlineTable as Table } from "@/lib/chat";
import { downloadCsv, slug, toCsv } from "@/lib/csv";

// The headlines a chat search returned, under the reply that used them. The rows are stored with
// the message, so an old conversation still shows and exports what was found then.

const PREVIEW = 8;
/** The most a search can return (backend storage/search.ts MAX_K). */
const MAX = 1000;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function exportCsv(t: Table) {
  downloadCsv(
    `${slug(t.topic)}-${t.to.slice(0, 10)}.csv`,
    toCsv(
      ["ref", "published_utc", "headline", "outlet", "url", "copies", "match"],
      t.rows.map((r) => [r.n, r.publishedAt, r.title, r.outlet, r.url, r.copies, r.match]),
    ),
  );
}

/** Sets how many headlines the search returns, and runs it again. */
function RerunForm({ t, onRerun }: { t: Table; onRerun: (limit: number) => Promise<string | null> }) {
  const [value, setValue] = useState(String(t.rows.length));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX) return setError(`Pick a number from 1 to ${MAX.toLocaleString("en")}.`);
    setBusy(true);
    setError(null);
    setError(await onRerun(limit));
    setBusy(false);
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-4 py-2 text-[12.5px] text-fg-3">
      <label className="flex items-center gap-2">
        Results
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={busy}
          aria-invalid={!!error}
          className="h-8 w-20 rounded-lg border border-line bg-transparent px-2.5 text-fg tabular-nums outline-none focus-visible:border-line-strong disabled:opacity-50"
        />
      </label>
      <button
        type="submit"
        disabled={busy}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-fg-2 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50"
      >
        <RotateCw size={12} strokeWidth={1.75} className={busy ? "animate-spin" : ""} aria-hidden /> {busy ? "Running…" : "Re-run"}
      </button>
      {error ? (
        <span role="alert" className="text-danger">
          {error}
        </span>
      ) : (
        <span className="text-fg-4">Up to {MAX.toLocaleString("en")}. Further down the list, matches get looser.</span>
      )}
    </form>
  );
}

export function HeadlineTable({ t, onRerun }: { t: Table; onRerun?: (limit: number) => Promise<string | null> }) {
  const [all, setAll] = useState(false);
  const rows = all ? t.rows : t.rows.slice(0, PREVIEW);
  const count = `${t.rows.length} ${t.rows.length === 1 ? "headline" : "headlines"}`;
  return (
    <section aria-label={`Results for ${t.topic}`} className="my-4 min-w-0 overflow-hidden rounded-xl border border-line text-[13px] leading-snug">
      <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-fg">{t.topic}</p>
          <p className="mt-0.5 text-[12px] text-fg-4">
            {count} · {t.days === 1 ? "last day" : `last ${t.days} days`} · best match first
          </p>
        </div>
        <button
          type="button"
          onClick={() => exportCsv(t)}
          aria-label={`Export ${count} as CSV`}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
        >
          <Download size={13} strokeWidth={1.75} aria-hidden /> Export CSV
        </button>
      </div>
      {onRerun && <RerunForm t={t} onRerun={onRerun} />}
      <div className={all ? "max-h-[70vh] overflow-y-auto" : undefined}>
      <table className="w-full table-fixed text-left">
        <thead className="hidden sm:table-header-group">
          <tr className="border-b border-line text-[12px] text-fg-4">
            <th scope="col" className="w-12 py-2 pl-4 font-normal">
              Ref
            </th>
            <th scope="col" className="px-3 py-2 font-normal">
              Headline
            </th>
            <th scope="col" className="hidden w-44 px-3 py-2 font-normal sm:table-cell">
              Outlet
            </th>
            <th scope="col" className="hidden w-20 py-2 pr-4 text-right font-normal sm:table-cell">
              Date
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60">
          {rows.map((r) => (
            <tr key={r.n} className="align-top transition-colors hover:bg-surface-2">
              <td className="w-12 py-2.5 pl-4 font-mono text-[11.5px] text-fg-4 tabular-nums">{r.n}</td>
              <td className="px-3 py-2.5 break-words">
                <a href={r.url} target="_blank" rel="noreferrer" className="!text-fg-2 hover:!text-fg hover:underline">
                  {r.title}
                </a>
                <span className="mt-1 block truncate text-[12px] text-fg-4 sm:hidden">
                  {r.outlet} · {day(r.publishedAt)}
                </span>
              </td>
              <td className="hidden truncate px-3 py-2.5 text-fg-4 sm:table-cell" title={r.outlet}>
                {r.outlet}
              </td>
              <td className="hidden py-2.5 pr-4 text-right whitespace-nowrap text-fg-4 tabular-nums sm:table-cell">{day(r.publishedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {t.rows.length > PREVIEW && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          className="w-full border-t border-line py-2.5 text-[12.5px] text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
        >
          {all ? "Show fewer" : `Show all ${t.rows.length}`}
        </button>
      )}
    </section>
  );
}
