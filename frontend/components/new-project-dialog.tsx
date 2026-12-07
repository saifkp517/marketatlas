"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, Plus, Sparkles, Trash2 } from "lucide-react";
import { CHAT_OPEN, prefillChat } from "@/components/agent-chat";
import { setDock } from "@/components/chat-dock";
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

// The one place a project's buckets are written by hand: new (from scratch), a draft the chat
// agent made (review, then launch), or a running project (edit, no duplicate). "Test on the last
// 24h" dry-runs the buckets on recent news before anything is saved or fetched.

type Form = { name: string; description: string; backfillDays: number; buckets: BucketForm[] };
type BucketForm = {
  name: string;
  description: string;
  keywords: string;
  examples: string;
  negatives: string;
  threshold: number | null;
  open: boolean;
};

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const emptyBucket = (): BucketForm => ({ name: "", description: "", keywords: "", examples: "", negatives: "", threshold: null, open: true });
const toForm = (s: Spec): Form => ({
  name: s.name,
  description: s.description ?? "",
  backfillDays: s.backfillDays ?? DEFAULT_BACKFILL_DAYS,
  buckets: s.buckets.map((b, i) => ({
    name: b.name,
    description: b.description,
    keywords: b.keywords.join(", "),
    examples: b.examples.join("\n"),
    negatives: b.negatives.join("\n"),
    threshold: b.threshold ?? null,
    open: i === 0,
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
}: {
  orgId: string;
  open: boolean;
  onClose: () => void;
  /** Edit this project (running: change its buckets; draft: review and launch). */
  projectId?: string;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [form, setForm] = useState<Form>({ name: "", description: "", backfillDays: DEFAULT_BACKFILL_DAYS, buckets: [emptyBucket()] });
  const [launched, setLaunched] = useState(false);
  const [loading, setLoading] = useState(!!projectId);
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SpecPreview | null>(null);
  const [similar, setSimilar] = useState<SimilarProject[] | null>(null);
  const [refetch, setRefetch] = useState(false);

  useEffect(() => {
    if (!open || !projectId) return;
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
    if (projectId) setLoading(true);
    setPreview(null);
    setSimilar(null);
    setError(null);
    onClose();
  };

  // Skip the form: a new conversation in the docked chat, with a starter line to finish.
  const askAgent = () => {
    close();
    setDock(true);
    window.dispatchEvent(new CustomEvent(CHAT_OPEN, { detail: null }));
    prefillChat("Set up a new project to watch ");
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
    const { data, error } = projectId
      ? await api<{ projectId: string }>(`${projectsPath(orgId)}/${projectId}/spec`, { method: "PUT", body })
      : await api<{ projectId: string }>(`${projectsPath(orgId)}/from-spec`, { method: "POST", body });
    setBusy(null);
    if (error?.status === 409) {
      setSimilar(((error.body?.similar as SimilarProject[]) ?? []).slice(0, 3));
      return;
    }
    if (error || !data) return setError(error?.message ?? "That didn't work.");
    refreshProjects();
    onSaved?.();
    close();
    if (!projectId) router.push(`/projects/${data.projectId}`);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(false);
  }

  const title = !projectId ? "New project" : launched ? "Edit project" : "Review draft";
  const action = !projectId ? "Create project" : launched ? "Save changes" : "Launch";
  const pv = (i: number) => preview?.buckets[i];

  return (
    <Dialog open={open} onClose={close} title={title} wide>
      {loading ? (
        <p className="py-8 text-[13px] text-fg-3">Loading…</p>
      ) : (
        <form onSubmit={submit} className="flex max-h-[min(78vh,820px)] flex-col gap-4">
          <div className="-mr-2 flex min-h-0 flex-col gap-4 overflow-y-auto pr-2">
            {!projectId && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-3/40 px-4 py-3">
                <p className="text-[13px] text-fg-2">
                  Rather not fill this in? <span className="text-fg-3">Describe it to the agent: it searches the news, writes the buckets and tests them for you.</span>
                </p>
                <button type="button" className={`${outlined} gap-1.5`} onClick={askAgent}>
                  <Sparkles size={14} /> Ask the agent instead
                </button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
              <Field label="Name">
                <input className={input} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Strait of Hormuz shipping" required />
              </Field>
              <Field label="Description">
                <input className={input} value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="One sentence: what this project watches" />
              </Field>
            </div>

            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className={mono}>Buckets · {form.buckets.length}</span>
                <span className="text-[12px] text-fg-4">A headline is kept when it is close to a bucket&apos;s examples (or hits a keyword) and closer to them than to its negatives.</span>
              </div>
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
                    {pv(i) && <span className="font-mono text-[11.5px] text-fg-3">~{pv(i)!.perDay}/day</span>}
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
                  {b.open && (
                    <div className="grid gap-3 border-t border-line/60 px-3 py-3 sm:grid-cols-2">
                      <Field label="What belongs here" className="sm:col-span-2">
                        <input className={input} value={b.description} onChange={(e) => setBucket(i, { description: e.target.value })} placeholder="Attacks on, or seizures of, commercial ships in or near the Strait" />
                      </Field>
                      <Field label="Example headlines · one per line, 5+" >
                        <textarea rows={5} className={`${input} h-auto resize-y py-2 text-[12.5px]`} value={b.examples} onChange={(e) => setBucket(i, { examples: e.target.value })} placeholder={"Iran seizes oil tanker in Strait of Hormuz\nDrone strikes tanker off Oman coast"} />
                      </Field>
                      <Field label="Close but wrong · one per line, 3+">
                        <textarea rows={5} className={`${input} h-auto resize-y py-2 text-[12.5px]`} value={b.negatives} onChange={(e) => setBucket(i, { negatives: e.target.value })} placeholder={"Oil prices edge up on demand outlook\nTanker rates climb in Asia"} />
                      </Field>
                      <Field label="Keywords · comma separated, always kept">
                        <input className={input} value={b.keywords} onChange={(e) => setBucket(i, { keywords: e.target.value })} placeholder="tanker seized, Hormuz" />
                      </Field>
                      <Field label={`Match threshold · ${b.threshold === null ? `auto${pv(i) ? ` (${pv(i)!.suggestedThreshold})` : ""}` : b.threshold.toFixed(2)}`}>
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
                    </div>
                  )}
                </div>
              ))}
              <button type="button" className={`${outlined} gap-1.5 self-start`} disabled={form.buckets.length >= 8} onClick={() => set({ buckets: [...form.buckets.map((b) => ({ ...b, open: false })), emptyBucket()] })}>
                <Plus size={14} /> Add bucket
              </button>
            </section>

            <section className="grid gap-3 sm:grid-cols-[180px_1fr] sm:items-start">
              <Field label="Days of history">
                <input
                  type="number"
                  min={1}
                  max={30}
                  className={input}
                  value={form.backfillDays}
                  onChange={(e) => set({ backfillDays: Math.min(30, Math.max(1, Number(e.target.value) || 1)) })}
                />
              </Field>
              <p className="text-[12.5px] text-fg-3 sm:pt-6">
                {coverage(form.backfillDays)} About {Math.max(1, Math.round((form.backfillDays * 12) / 60))}h to fill with 8 workers.
                {launched && (
                  <label className="mt-2 flex items-center gap-2 text-fg-2">
                    <input type="checkbox" checked={refetch} onChange={(e) => setRefetch(e.target.checked)} />
                    Re-match the whole window with the new buckets (fetches it again)
                  </label>
                )}
              </p>
            </section>

            {preview && (
              <section className="rounded-lg border border-line bg-sunk px-4 py-3 text-[13px]" aria-live="polite">
                <p className="text-fg">
                  ~{preview.perDay} headlines/day{" "}
                  <span className="text-fg-3">
                    in a test on {preview.sample.headlines.toLocaleString()} English headlines from the last {preview.sample.hours}h
                  </span>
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
                  {projectId ? "Save anyway" : "Create a new one anyway"}
                </button>
              </section>
            )}
            {error && <p className="text-[13px] text-danger">{error}</p>}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-line pt-4">
            <button type="button" className={outlined} onClick={() => void runPreview()} disabled={!!busy}>
              {busy === "preview" ? "Testing on recent news…" : preview ? "Test again" : "Test on the last 24h"}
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
    </Dialog>
  );
}

/** Kept as the name the home page and sidebar import. */
export function NewProjectDialog(p: { orgId: string; open: boolean; onClose: () => void }) {
  return <ProjectDialog {...p} />;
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
