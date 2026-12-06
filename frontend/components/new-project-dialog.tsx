"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Dialog } from "@/components/dialog";
import { api } from "@/lib/auth-client";
import { createDraft, projectsPath, refreshProjects } from "@/lib/projects";
import { TEMPLATES } from "@/lib/templates";
import { input, mono, outlined, solid } from "@/lib/ui";

// Two ways in: describe what to watch (the server builds a semantic project, ~1 min), or a name +
// optional template, which makes a draft and opens the setup editor.
export function NewProjectDialog({
  orgId,
  open,
  onClose,
  template: initial = "",
}: {
  orgId: string;
  open: boolean;
  onClose: () => void;
  template?: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [template, setTemplate] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"intent" | "editor">("intent");
  const [intent, setIntent] = useState("");
  const [days, setDays] = useState(7);

  // Re-sync when reopened for a different template.
  const [lastInitial, setLastInitial] = useState(initial);
  if (lastInitial !== initial) {
    setLastInitial(initial);
    setTemplate(initial);
  }

  async function fromIntent() {
    if (!intent.trim()) return setError("Describe what to watch.");
    setBusy(true);
    setError(null);
    const { data, error } = await api<{ projectId: string }>(
      `${projectsPath(orgId)}/from-intent`,
      {
        method: "POST",
        body: { intent: intent.trim(), backfillDays: days },
      },
    );
    setBusy(false);
    if (error || !data?.projectId)
      return setError(error?.message ?? "That didn't work.");
    setIntent("");
    refreshProjects();
    onClose();
    router.push(`/projects/${data.projectId}`);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === "intent") return fromIntent();
    const t = TEMPLATES.find((x) => x.id === template);
    const finalName = name.trim() || t?.name || "";
    if (!finalName) return setError("Give it a name.");
    setBusy(true);
    setError(null);
    const { data, error } = await createDraft(orgId, finalName, t?.draft);
    setBusy(false);
    if (error || !data) return setError(error?.message ?? "That didn't work.");
    setName("");
    onClose();
    router.push(`/projects/${data.id}/setup`);
  }

  return (
    <Dialog open={open} onClose={onClose} title="New project">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div
          className="flex gap-1.5"
          role="tablist"
          aria-label="How to set it up"
        >
          {(
            [
              ["intent", "Describe what to watch"],
              ["editor", "Set up by hand"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              disabled={busy}
              onClick={() => {
                setMode(id);
                setError(null);
              }}
              className={`rounded-lg border px-2.5 py-1 text-[13px] transition-colors ${
                mode === id
                  ? "border-line-strong bg-surface-3 text-fg"
                  : "border-line text-fg-3 hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "intent" ? (
          <>
            <textarea
              autoFocus
              rows={4}
              className={`${input} h-auto resize-none py-2`}
              placeholder="Shipping disruption around the Strait of Hormuz: tanker attacks, insurance, oil prices"
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              aria-label="What to watch"
              aria-invalid={!!error}
              disabled={busy}
            />
            <label className="flex items-center justify-between gap-3 text-[13px] text-fg-3">
              Days of history to fill in
              <input
                type="number"
                min={1}
                max={30}
                className={`${input} w-20`}
                value={days}
                onChange={(e) =>
                  setDays(
                    Math.min(30, Math.max(1, Number(e.target.value) || 1)),
                  )
                }
                disabled={busy}
              />
            </label>
            {busy && (
              <p className="text-[13px] text-fg-3" aria-live="polite">
                Building topics and example headlines. This takes about a
                minute…
              </p>
            )}
          </>
        ) : (
          <>
            <input
              autoFocus
              className={input}
              placeholder={
                TEMPLATES.find((x) => x.id === template)?.name ?? "Hormuz watch"
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-label="Project name"
              aria-invalid={!!error}
            />
            <div>
              <p className={`${mono} mb-2`}>Start from</p>
              <div className="flex flex-wrap gap-1.5">
                {[{ id: "", name: "Blank" }, ...TEMPLATES].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTemplate(t.id)}
                    className={`rounded-lg border px-2.5 py-1 text-[13px] transition-colors ${
                      template === t.id
                        ? "border-line-strong bg-surface-3 text-fg"
                        : "border-line text-fg-3 hover:text-fg"
                    }`}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className={outlined}
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className={solid} disabled={busy}>
            {busy
              ? mode === "intent"
                ? "Building…"
                : "Creating…"
              : mode === "intent"
                ? "Create project"
                : "Continue"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
