"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Dialog } from "@/components/dialog";
import { createDraft } from "@/lib/projects";
import { TEMPLATES } from "@/lib/templates";
import { input, mono, outlined, solid } from "@/lib/ui";

// Name + optional template. Enter makes a draft and opens its setup editor.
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

  // Re-sync when reopened for a different template.
  const [lastInitial, setLastInitial] = useState(initial);
  if (lastInitial !== initial) {
    setLastInitial(initial);
    setTemplate(initial);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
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
        <input
          autoFocus
          className={input}
          placeholder={TEMPLATES.find((x) => x.id === template)?.name ?? "Hormuz watch"}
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
                className={`border px-2.5 py-1 text-[13px] transition-colors ${
                  template === t.id ? "border-line-strong bg-surface-2 text-fg" : "border-line text-fg-3 hover:text-fg"
                }`}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={outlined} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={solid} disabled={busy}>
            {busy ? "Creating…" : "Continue"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
