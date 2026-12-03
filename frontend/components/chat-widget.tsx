"use client";

import { AnimatePresence, motion } from "motion/react";
import { ArrowUp, ChefHat, ChevronDown, Minus, RotateCcw, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Markdown } from "@/components/chat";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/auth-client";
import { useProjects } from "@/lib/projects";

// Floating chat with the project's agent (Haiku steward up front, Sonnet research in the
// background). One session per project, kept in localStorage so a reload picks it up again.

type Source = { n: number; url: string };
type Msg = { id: string; role: "user" | "assistant"; text: string; sources?: Source[] };
type Job = { id: string; status: string; question: string; kind: string };

const SUGGESTIONS = ["What happened today, and why does it matter?", "Should I be concerned about anything?", "Which projects do I have?"];
const spring = { type: "spring", stiffness: 420, damping: 32 } as const;

const PROJECT_KEY = "ma-chat:project";

/** One chat for the whole app: follows the project in the URL, else the last one used. */
export function GlobalChat() {
  const pathname = usePathname();
  const { orgId, projects } = useProjects();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const live = (projects ?? []).filter((p) => p.launchedAt);
  const fromUrl = pathname.match(/^\/projects\/([0-9a-f-]{36})/)?.[1];
  useEffect(() => {
    if (fromUrl) setPicked(fromUrl);
  }, [fromUrl]);
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(PROJECT_KEY);
  } catch {}
  const current = [picked, stored].map((id) => live.find((p) => p.id === id)).find(Boolean) ?? live[0];
  if (!orgId || !current) return null;
  const pick = (id: string) => {
    setPicked(id);
    try {
      localStorage.setItem(PROJECT_KEY, id);
    } catch {}
  };
  return (
    <ChatWidget
      key={current.id}
      orgId={orgId}
      projectId={current.id}
      projectName={current.name}
      projects={live.map((p) => ({ id: p.id, name: p.name }))}
      onSwitch={pick}
      open={open}
      setOpen={setOpen}
    />
  );
}

function ChatWidget({
  orgId,
  projectId,
  projectName,
  projects,
  onSwitch,
  open,
  setOpen,
}: {
  orgId: string;
  projectId: string;
  projectName: string;
  projects: { id: string; name: string }[];
  onSwitch: (id: string) => void;
  open: boolean;
  setOpen: (v: boolean | ((o: boolean) => boolean)) => void;
}) {
  const base = `/api/workspaces/${orgId}/projects/${projectId}/chat`;
  const storeKey = `ma-chat:${projectId}`;
  const [session, setSession] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const seenDone = useRef(new Set<string>());

  // restore the session
  useEffect(() => {
    const id = localStorage.getItem(storeKey);
    if (!id) return;
    api<{ messages: { seq: number; role: Msg["role"]; text: string; turn?: { sources?: Source[] } }[]; jobs: Job[] }>(
      `${base}/sessions/${id}`,
    ).then(({ data }) => {
      if (!data) return localStorage.removeItem(storeKey);
      setSession(id);
      setMsgs(data.messages.map((m) => ({ id: String(m.seq), role: m.role, text: m.text, sources: m.turn?.sources })));
      setJobs(data.jobs);
      data.jobs.filter((j) => j.status !== "queued" && j.status !== "running").forEach((j) => seenDone.current.add(j.id));
    });
  }, [base, storeKey]);

  // watch background research
  const running = jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!session || !running) return;
    const t = setInterval(async () => {
      const { data } = await api<Job[]>(`${base}/sessions/${session}/jobs`);
      if (!data) return;
      setJobs(data);
      const fresh = data.filter((j) => j.status === "done" && !seenDone.current.has(j.id));
      fresh.forEach((j) => seenDone.current.add(j.id));
      if (fresh.length) {
        setMsgs((m) => [
          ...m,
          ...fresh.map((j) => ({
            id: `job-${j.id}`,
            role: "assistant" as const,
            text: `🍳 Research is in: **${j.question}**. Say "show me" and I'll bring it out.`,
          })),
        ]);
        if (!open) setUnread((u) => u + fresh.length);
      }
    }, 4000);
    return () => clearInterval(t);
  }, [base, session, running, open]);

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, busy, open]);
  useEffect(() => {
    if (open) setUnread(0);
  }, [open]);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setDraft("");
    setError(null);
    setMsgs((m) => [...m, { id: `u-${Date.now()}`, role: "user", text: q }]);
    setBusy(true);
    let id = session;
    if (!id) {
      const { data, error } = await api<{ id: string }>(`${base}/sessions`, { method: "POST" });
      if (!data) {
        setBusy(false);
        return setError(error?.message ?? "Couldn't start a chat.");
      }
      id = data.id;
      setSession(id);
      localStorage.setItem(storeKey, id);
    }
    const { data, error } = await api<{
      text: string;
      sources: Source[];
      trace: { tool: string }[];
      switchTo?: { id: string; name: string };
    }>(
      `${base}/sessions/${id}/messages`,
      { method: "POST", body: { message: q } },
    );
    setBusy(false);
    if (!data) return setError(error?.message ?? "No answer. Try again.");
    setMsgs((m) => [...m, { id: `a-${Date.now()}`, role: "assistant", text: data.text, sources: data.sources }]);
    if (data.switchTo) return setTimeout(() => onSwitch(data.switchTo!.id), 900);
    if (data.trace.some((c) => c.tool === "startResearch" || c.tool === "proposeProject")) {
      const r = await api<Job[]>(`${base}/sessions/${id}/jobs`);
      if (r.data) setJobs(r.data);
    }
  }

  function reset() {
    localStorage.removeItem(storeKey);
    setSession(null);
    setMsgs([]);
    setJobs([]);
    setError(null);
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(draft);
  };

  return (
    <div className="fixed right-5 bottom-5 z-50 flex flex-col items-end gap-3">
      <AnimatePresence>
        {open && (
          <motion.section
            key="panel"
            aria-label="Chat with MarketAtlas"
            initial={{ opacity: 0, y: 24, scale: 0.92, filter: "blur(6px)" }}
            animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
            exit={{ opacity: 0, y: 16, scale: 0.95, filter: "blur(4px)" }}
            transition={spring}
            style={{ transformOrigin: "bottom right" }}
            className="flex h-[min(620px,calc(100dvh-10rem))] w-[min(400px,calc(100vw-2.5rem))] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl shadow-black/50"
          >
            <header className="flex items-center gap-3 border-b border-line px-4 py-3">
              <motion.div
                animate={{ rotate: busy ? 360 : 0 }}
                transition={busy ? { repeat: Infinity, duration: 2.4, ease: "linear" } : { duration: 0.4 }}
                className="relative grid size-9 place-items-center rounded-full bg-surface-2"
              >
                <Logo size={20} />
                <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-emerald-400" />
              </motion.div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium text-fg">MarketAtlas</p>
                {busy || running ? (
                  <p className="truncate text-[12px] text-fg-3">{busy ? "Thinking…" : "Researching in the background"}</p>
                ) : (
                  <label className="relative flex items-center gap-1 text-[12px] text-fg-3 hover:text-fg">
                    <span className="sr-only">Project</span>
                    <select
                      value={projectId}
                      onChange={(e) => onSwitch(e.target.value)}
                      className="max-w-full cursor-pointer appearance-none truncate bg-transparent pr-4 outline-none"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id} className="bg-surface text-fg">
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-0 size-3" />
                  </label>
                )}
              </div>
              <Button variant="ghost" size="icon" aria-label="New chat" onClick={reset} className="text-fg-3 hover:text-fg">
                <RotateCcw className="size-4" />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Minimise" onClick={() => setOpen(false)} className="text-fg-3 hover:text-fg">
                <Minus className="size-4" />
              </Button>
            </header>

            <AnimatePresence>
              {jobs
                .filter((j) => j.status === "queued" || j.status === "running")
                .map((j) => (
                  <motion.div
                    key={j.id}
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="overflow-hidden border-b border-line bg-amber-500/10"
                  >
                    <div className="flex items-center gap-2 px-4 py-2 text-[12px] text-amber-200">
                      <motion.span animate={{ y: [0, -3, 0] }} transition={{ repeat: Infinity, duration: 1.2 }}>
                        <ChefHat className="size-3.5" />
                      </motion.span>
                      <span className="min-w-0 flex-1 truncate">{j.question}</span>
                      <button
                        className="text-amber-200/70 hover:text-amber-100"
                        aria-label="Cancel research"
                        onClick={async () => {
                          await api(`${base}/sessions/${session}/jobs/${j.id}/cancel`, { method: "POST" });
                          const r = await api<Job[]>(`${base}/sessions/${session}/jobs`);
                          if (r.data) setJobs(r.data);
                        }}
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  </motion.div>
                ))}
            </AnimatePresence>

            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {msgs.length === 0 && !busy && (
                <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-col items-center pt-6 text-center">
                  <motion.div
                    animate={{ y: [0, -6, 0], rotate: [0, -6, 6, 0] }}
                    transition={{ repeat: Infinity, duration: 3.2, ease: "easeInOut" }}
                    className="grid size-14 place-items-center rounded-2xl bg-surface-2"
                  >
                    <Logo size={30} />
                  </motion.div>
                  <p className="mt-4 text-[15px] text-fg">Hey! Ask me about {projectName}.</p>
                  <p className="mt-1 text-[12.5px] text-fg-3">Quick answers right away, deep research in the background.</p>
                  <div className="mt-5 flex flex-col gap-2">
                    {SUGGESTIONS.map((s, i) => (
                      <motion.button
                        key={s}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.15 + i * 0.07, ...spring }}
                        whileHover={{ scale: 1.03, x: 2 }}
                        whileTap={{ scale: 0.97 }}
                        onClick={() => void send(s)}
                        className="rounded-full border border-line px-3.5 py-1.5 text-[13px] text-fg-2 hover:border-fg-4 hover:text-fg"
                      >
                        {s}
                      </motion.button>
                    ))}
                  </div>
                </motion.div>
              )}
              <AnimatePresence initial={false}>
                {msgs.map((m) => (
                  <motion.div
                    key={m.id}
                    layout
                    initial={{ opacity: 0, y: 12, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={spring}
                    className={`flex gap-2 ${m.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    {m.role === "assistant" && (
                      <div className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-surface-2">
                        <Logo size={13} />
                      </div>
                    )}
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[13.5px] leading-relaxed ${
                        m.role === "user" ? "rounded-br-md bg-blue-600 text-white" : "rounded-bl-md bg-surface-2 text-fg-2"
                      }`}
                    >
                      {m.role === "user" ? m.text : <Markdown text={m.text} cite={(n) => m.sources?.find((s) => s.n === n)?.url} />}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              {busy && (
                <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-2">
                  <div className="grid size-6 place-items-center rounded-full bg-surface-2">
                    <Logo size={13} />
                  </div>
                  <div className="flex gap-1 rounded-2xl rounded-bl-md bg-surface-2 px-3.5 py-3">
                    {[0, 1, 2].map((i) => (
                      <motion.span
                        key={i}
                        className="size-1.5 rounded-full bg-fg-3"
                        animate={{ y: [0, -4, 0], opacity: [0.4, 1, 0.4] }}
                        transition={{ repeat: Infinity, duration: 0.9, delay: i * 0.15 }}
                      />
                    ))}
                  </div>
                </motion.div>
              )}
              {error && <p className="text-center text-[12px] text-red-400">{error}</p>}
              <div ref={end} />
            </div>

            <form onSubmit={onSubmit} className="flex items-center gap-2 border-t border-line p-3">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Ask anything…"
                aria-label="Message"
                className="h-10 min-w-0 flex-1 rounded-full bg-surface-2 px-4 text-[13.5px] text-fg outline-none placeholder:text-fg-4 focus:ring-1 focus:ring-fg-4"
              />
              <motion.button
                type="submit"
                aria-label="Send"
                disabled={!draft.trim() || busy}
                whileHover={{ scale: 1.08 }}
                whileTap={{ scale: 0.9, rotate: -12 }}
                className="grid size-10 shrink-0 place-items-center rounded-full bg-blue-600 text-white disabled:opacity-40"
              >
                <ArrowUp className="size-4" />
              </motion.button>
            </form>
          </motion.section>
        )}
      </AnimatePresence>

      <motion.button
        aria-label={open ? "Close chat" : "Open chat"}
        onClick={() => setOpen((o) => !o)}
        initial={{ scale: 0, rotate: -90 }}
        animate={{ scale: 1, rotate: 0 }}
        whileHover={{ scale: 1.1 }}
        whileTap={{ scale: 0.9 }}
        transition={spring}
        className="relative grid size-14 place-items-center rounded-full border border-line bg-surface-2 shadow-xl shadow-black/40"
      >
        {!open && (
          <motion.span
            aria-hidden
            className="absolute inset-0 rounded-full border border-blue-500/60"
            animate={{ scale: [1, 1.35], opacity: [0.7, 0] }}
            transition={{ repeat: Infinity, duration: 2.2, ease: "easeOut" }}
          />
        )}
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={open ? "x" : "logo"}
            initial={{ rotate: -90, opacity: 0, scale: 0.5 }}
            animate={{ rotate: 0, opacity: 1, scale: 1 }}
            exit={{ rotate: 90, opacity: 0, scale: 0.5 }}
            transition={{ duration: 0.18 }}
          >
            {open ? <X className="size-5 text-fg" /> : <Logo size={26} />}
          </motion.span>
        </AnimatePresence>
        <AnimatePresence>
          {unread > 0 && !open && (
            <motion.span
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0 }}
              className="absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-amber-500 text-[11px] font-medium text-black"
            >
              {unread}
            </motion.span>
          )}
        </AnimatePresence>
      </motion.button>
    </div>
  );
}
