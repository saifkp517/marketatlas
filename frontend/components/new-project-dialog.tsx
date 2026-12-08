"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Dialog } from "@/components/dialog";
import { api } from "@/lib/auth-client";
import {
  DEFAULT_BACKFILL_DAYS,
  projectsPath,
  refreshProjects,
  type SimilarProject,
  type Spec,
  type SpecBucket,
  type SpecPreview,
} from "@/lib/projects";
import { input, mono, outlined, solid, textLink } from "@/lib/ui";

// The one place a project's buckets are edited by hand: a draft the chat agent made (review,
// then launch) or a running project (edit, no duplicate). New projects start in the chat. "Test on the last
// 24h" dry-runs the buckets on recent news before anything is saved or fetched.

type Form = { name: string; description: string; backfillDays: number; buckets: BucketForm[] };
type BucketForm = {
  name: string;
  description: string;
  keywords: string;
  examples: string;
  negatives: string;
  threshold: number | null;
  /** Expanded: what it catches. */
  open: boolean;
  /** The editing fields instead of the summary. */
  edit: boolean;
};

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const emptyBucket = (): BucketForm => ({ name: "", description: "", keywords: "", examples: "", negatives: "", threshold: null, open: true, edit: true });
const toForm = (s: Spec): Form => ({
  name: s.name,
  description: s.description ?? "",
  backfillDays: s.backfillDays ?? DEFAULT_BACKFILL_DAYS,
  buckets: s.buckets.map((b) => ({
    name: b.name,
    description: b.description,
    keywords: b.keywords.join(", "),
    examples: b.examples.join("\n"),
    negatives: b.negatives.join("\n"),
    threshold: b.threshold ?? null,
    open: false,
    edit: false,
  })),
});
const toSpec = (f: Form): Spec => ({
  name: f.name.trim(),
  description: f.description.trim(),
  backfillDays: f.backfillDays,
  buckets: f.buckets.map(
    (b): SpecBucket => ({
      name: b.name.trim(),
      description: b.description.trim(),
      keywords: b.keywords.split(",").map((x) => x.trim()).filter(Boolean),
      examples: lines(b.examples),
      negatives: lines(b.negatives),
      ...(b.threshold !== null ? { threshold: b.threshold } : {}),
    }),
  ),
});

/** What each backfill length leaves empty (the charts' data needs). */
function coverage(days: number): string {
  if (days >= 15) return "Every chart fills in: weekday baselines and 7/14-day comparisons have history.";
  const gaps = [
    days < 14 && "weekday factor of observed vs expected (14d)",
    days < 14 && "14-day historical comparison",
    days < 7 && "7-day comparison",
    days < 2 && "observed vs expected and bursts (48h)",
  ].filter(Boolean);
  return `Stays empty: ${gaps.join(", ")}.`;
}

export function ProjectDialog({
  orgId,
  open,
  onClose,
  projectId,
  onSaved,
  inline,
}: {
  orgId: string;
  open: boolean;
  onClose: () => void;
  /** The project to edit (running: change its buckets; draft: review and launch). */
  projectId: string;
  onSaved?: () => void;
  /** In the page (the draft review) instead of a pop-up. */
  inline?: boolean;
}) {
  const [form, setForm] = useState<Form>({ name: "", description: "", backfillDays: DEFAULT_BACKFILL_DAYS, buckets: [emptyBucket()] });
  const [launched, setLaunched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SpecPreview | null>(null);
  const [similar, setSimilar] = useState<SimilarProject[] | null>(null);
  const [refetch, setRefetch] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void api<Spec & { launched: boolean }>(`${projectsPath(orgId)}/${projectId}/spec`).then(({ data, error }) => {
      if (!live) return;
      setLoading(false);
      if (error || !data) return setError(error?.message ?? "Couldn't load the project.");
      setForm(toForm(data));
      setLaunched(data.launched);
    });
    return () => {
      live = false;
    };
  }, [open, orgId, projectId]);

  // Next open of an existing project starts from a fresh load, not the last form.
  const close = () => {
    setLoading(true);
    setPreview(null);
    setSimilar(null);
    setError(null);
    onClose();
  };

  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setSimilar(null);
  };
  const setBucket = (i: number, patch: Partial<BucketForm>) =>
    set({ buckets: form.buckets.map((b, j) => (j === i ? { ...b, ...patch } : b)) });

  async function runPreview(f = form) {
    setBusy("preview");
    setError(null);
    const { data, error } = await api<SpecPreview>(`${projectsPath(orgId)}/preview`, {
      method: "POST",
      body: { spec: toSpec(f), projectId },
    });
    setBusy(null);
    if (error || !data) return setError(error?.message ?? "The test run failed.");
    setPreview(data);
  }

  async function save(allowSimilar = false) {
    setBusy("save");
    setError(null);
    const body = { spec: toSpec(form), allowSimilar, refetch };
    const { data, error } = await api<{ projectId: string }>(`${projectsPath(orgId)}/${projectId}/spec`, { method: "PUT", body });
    setBusy(null);
    if (error?.status === 409) {
      setSimilar(((error.body?.similar as SimilarProject[]) ?? []).slice(0, 3));
      return;
    }
    if (error || !data) return setError(error?.message ?? "That didn't work.");
    refreshProjects();
    onSaved?.();
    close();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(false);
  }

  const title = launched ? "Edit project" : "Review draft";
  const action = launched ? "Save changes" : "Launch";
  const pv = (i: number) => preview?.buckets[i];

  const body = (
    <>
      {loading ? (
        <p className="py-8 text-[13px] text-fg-3">Loading…</p>
      ) : (
        <form onSubmit={submit} className={`flex flex-col gap-4 ${inline ? "" : "max-h-[min(78vh,820px)]"}`}>
          <div className={`flex min-h-0 flex-col gap-4 ${inline ? "" : "-mr-2 overflow-y-auto pr-2"}`}>
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr_130px]">
              <Field label="Name">
                <input className={input} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Strait of Hormuz shipping" required />
              </Field>
              <Field label="What you want to learn">
                <input className={input} value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="One sentence: what this project watches" />
              </Field>
              <Field label="Days of history">
                <input
                  type="number"
                  min={1}
                  max={30}
                  className={input}
                  title={coverage(form.backfillDays)}
                  value={form.backfillDays}
                  onChange={(e) => set({ backfillDays: Math.min(30, Math.max(1, Number(e.target.value) || 1)) })}
                />
              </Field>
              {launched && (
                <label className="flex items-center gap-2 text-[12.5px] text-fg-2 sm:col-span-3">
                  <input type="checkbox" checked={refetch} onChange={(e) => setRefetch(e.target.checked)} />
                  Re-match the whole window with the new buckets (fetches it again)
                </label>
              )}
            </div>

            <p className="text-[14px] text-fg-2">
              We&apos;ll look for news around these {form.buckets.length} areas.{" "}
              <span className="text-fg-3">Open one to see the kind of headline it catches.</span>
            </p>

            <section className="flex flex-col gap-2">
              {form.buckets.map((b, i) => (
                <div key={i} className="rounded-lg border border-line bg-surface-3/40">
                  <div className="flex items-center gap-2 px-3 py-2">
                    <button type="button" aria-label={b.open ? "Collapse" : "Expand"} onClick={() => setBucket(i, { open: !b.open })} className="text-fg-3 hover:text-fg">
                      {b.open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                    </button>
                    <input
                      className="h-7 min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-fg-4"
                      value={b.name}
                      onChange={(e) => setBucket(i, { name: e.target.value })}
                      placeholder={`Bucket ${i + 1} name, e.g. Tanker attacks`}
                      aria-label="Bucket name"
                    />
                    {pv(i) && <span className="shrink-0 text-[12px] text-fg-3">about {pv(i)!.perDay} a day</span>}
                    <button
                      type="button"
                      aria-label="Remove bucket"
                      disabled={form.buckets.length < 2}
                      onClick={() => set({ buckets: form.buckets.filter((_, j) => j !== i) })}
                      className="text-fg-4 hover:text-danger disabled:opacity-30"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  {b.open && !b.edit && (
                    <div className="flex flex-col gap-2.5 px-3 pb-3 pl-9 text-[13px]">
                      {b.description && <p className="text-fg-3">{b.description}</p>}
                      {lines(b.examples).length > 0 && (
                        <div>
                          <p className="mb-1 text-[12px] text-fg-4">Catches headlines like</p>
                          <ul className="flex flex-col gap-1">
                            {lines(b.examples)
                              .slice(0, 3)
                              .map((x) => (
                                <li key={x} className="truncate border-l-2 border-amber/40 pl-2.5 text-fg-2" title={x}>
                                  {x}
                                </li>
                              ))}
                          </ul>
                        </div>
                      )}
                      {pv(i) && pv(i)!.top.length > 0 && (
                        <p className="text-[12px] text-fg-4">
                          Today it caught: <span className="text-fg-3">“{pv(i)!.top[0]}”</span>
                        </p>
                      )}
                      <button type="button" className={`${textLink} self-start text-[12.5px]`} onClick={() => setBucket(i, { edit: true })}>
                        Edit details
                      </button>
                    </div>
                  )}
                  {b.open && b.edit && (
                    <div className="grid gap-3 border-t border-line/60 px-3 py-3 sm:grid-cols-2">
                      <Field label="What belongs here" className="sm:col-span-2">
                        <input className={input} value={b.description} onChange={(e) => setBucket(i, { description: e.target.value })} placeholder="Attacks on, or seizures of, commercial ships in or near the Strait" />
                      </Field>
                      <Field label="Headlines it should catch · one per line">
                        <textarea rows={5} className={`${input} h-auto resize-y py-2 text-[12.5px]`} value={b.examples} onChange={(e) => setBucket(i, { examples: e.target.value })} placeholder={"Iran seizes oil tanker in Strait of Hormuz\nDrone strikes tanker off Oman coast"} />
                      </Field>
                      <Field label="Similar headlines it should skip · one per line">
                        <textarea rows={5} className={`${input} h-auto resize-y py-2 text-[12.5px]`} value={b.negatives} onChange={(e) => setBucket(i, { negatives: e.target.value })} placeholder={"Oil prices edge up on demand outlook\nTanker rates climb in Asia"} />
                      </Field>
                      <Field label="Always catch these words · comma separated">
                        <input className={input} value={b.keywords} onChange={(e) => setBucket(i, { keywords: e.target.value })} placeholder="tanker seized, Hormuz" />
                      </Field>
                      <Field label={`Strictness · ${b.threshold === null ? "automatic" : b.threshold < 0.5 ? "loose" : b.threshold < 0.7 ? "balanced" : "strict"}`}>
                        <div className="flex h-[34px] items-center gap-3">
                          <input
                            type="range"
                            min={0.3}
                            max={0.95}
                            step={0.01}
                            value={b.threshold ?? pv(i)?.suggestedThreshold ?? 0.6}
                            onChange={(e) => setBucket(i, { threshold: Number(e.target.value) })}
                            onMouseUp={() => preview && void runPreview()}
                            onKeyUp={() => preview && void runPreview()}
                            className="flex-1 accent-[var(--color-fg)]"
                            aria-label="Match threshold"
                          />
                          {b.threshold !== null && (
                            <button type="button" className={textLink} onClick={() => setBucket(i, { threshold: null })}>
                              Auto
                            </button>
                          )}
                        </div>
                      </Field>
                      {pv(i) && <Samples b={pv(i)!} />}
                      <button type="button" className={`${textLink} self-start text-[12.5px]`} onClick={() => setBucket(i, { edit: false })}>
                        Done editing
                      </button>
                    </div>
                  )}
                </div>
              ))}
              <button type="button" className={`${outlined} gap-1.5 self-start`} disabled={form.buckets.length >= 8} onClick={() => set({ buckets: [...form.buckets.map((b) => ({ ...b, open: false, edit: false })), emptyBucket()] })}>
                <Plus size={14} /> Add an area
              </button>
            </section>


            {preview && (
              <section className="rounded-lg border border-line bg-sunk px-4 py-3 text-[13px]" aria-live="polite">
                <p className="text-fg">
                  About {preview.perDay} headlines a day{" "}
                  <span className="text-fg-3">would be caught, judging by the last {preview.sample.hours} hours of news.</span>
                </p>
                {preview.warnings.map((w) => (
                  <p key={w} className="mt-1 text-amber">{w}</p>
                ))}
                {preview.similar.length > 0 && <SimilarList similar={preview.similar} onPick={close} />}
              </section>
            )}

            {similar && (
              <section role="alert" className="rounded-lg border border-amber/40 bg-surface-3 px-4 py-3 text-[13px]">
                <p className="text-fg">The workspace already watches this topic.</p>
                <SimilarList similar={similar} onPick={close} />
                <button type="button" className={`${outlined} mt-3`} onClick={() => void save(true)} disabled={!!busy}>
                  Save anyway
                </button>
              </section>
            )}
            {error && <p className="text-[13px] text-danger">{error}</p>}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line pt-4">
            <button type="button" className={outlined} onClick={() => void runPreview()} disabled={!!busy}>
              {busy === "preview" ? "Checking today's news…" : preview ? "Check again" : "Preview on today's news"}
            </button>
            <div className="flex gap-2">
              <button type="button" className={outlined} onClick={close} disabled={busy === "save"}>
                Cancel
              </button>
              <button type="submit" className={solid} disabled={!!busy}>
                {busy === "save" ? "Saving…" : action}
              </button>
            </div>
          </div>
        </form>
      )}
    </>
  );
  if (inline) return open ? body : null;
  return (
    <Dialog open={open} onClose={close} title={title} wide>
      {body}
    </Dialog>
  );
}

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1.5 ${className}`}>
      <span className="text-[12px] text-fg-3">{label}</span>
      {children}
    </label>
  );
}

function Samples({ b }: { b: SpecPreview["buckets"][number] }) {
  const col = (title: string, xs: string[], tone: string) => (
    <div className="min-w-0">
      <p className={`${mono} mb-1`}>{title}</p>
      {xs.length ? (
        <ul className="flex flex-col gap-1">
          {xs.map((x) => (
            <li key={x} className={`truncate text-[12.5px] ${tone}`} title={x}>
              {x}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-fg-4">None</p>
      )}
    </div>
  );
  return (
    <div className="grid gap-3 rounded-md bg-sunk p-3 sm:col-span-2 sm:grid-cols-3">
      {col("Kept", b.top, "text-fg-2")}
      {col("Only just kept", b.borderline, "text-fg-3")}
      {col("Only just missed", b.nearMisses, "text-fg-4")}
    </div>
  );
}

function SimilarList({ similar, onPick }: { similar: SimilarProject[]; onPick: () => void }) {
  return (
    <ul className="mt-2 flex flex-col gap-1">
      {similar.map((s) => (
        <li key={s.projectId} className="text-fg-2">
          Similar to{" "}
          <Link href={`/projects/${s.projectId}?edit=1`} onClick={onPick} className="text-fg underline underline-offset-2">
            {s.name}
          </Link>{" "}
          <span className="text-fg-4">({Math.round(s.similarity * 100)}% alike{s.launched ? "" : ", a draft"})</span> — edit it instead?
        </li>
      ))}
    </ul>
  );
}
