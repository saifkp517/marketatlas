"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { api } from "@/lib/auth-client";
import { input, solid } from "@/lib/ui";

// The little bot floating over the home page. Click it and tell the developer what to change:
// the message is emailed to them (backend/src/feedback).

const MAX_LENGTH = 2000;

/** `email` is the signed-in person's; guests can type one if they want a reply. */
export function FeedbackBot({ email }: { email?: string }) {
  const [open, setOpen] = useState(false);
  // The draft lives here, so closing the box doesn't lose it.
  const [message, setMessage] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const bot = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  function toggle() {
    if (!open && state === "sent") setState("idle");
    setOpen(!open);
  }

  function close() {
    setOpen(false);
    bot.current?.focus();
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (state === "sending" || !message.trim()) return;
    setState("sending");
    setError(null);
    const { error } = await api("/api/feedback", { method: "POST", body: { message, email: email ? undefined : replyTo } });
    if (error) {
      setState("idle");
      return setError(error.message);
    }
    setMessage("");
    setState("sent");
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
  };

  return (
    // Sits above the composer until the window is wide enough to have a free corner beside it.
    <div ref={root} className="fixed right-4 bottom-[152px] z-30 min-[1360px]:bottom-4">
      {open && (
        <div
          role="dialog"
          aria-labelledby={titleId}
          onKeyDown={onKey}
          className="rise absolute right-0 bottom-full mb-3 w-[300px] max-w-[calc(100vw-32px)] rounded-xl border border-line bg-surface-4 p-3.5 text-left shadow-xl shadow-black/40"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 id={titleId} className="text-[13.5px] font-medium text-fg">
              {state === "sent" ? "Sent, thank you" : "What should we change?"}
            </h2>
            <button type="button" onClick={close} aria-label="Close" className="-mr-1 grid size-7 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg">
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
          {state === "sent" ? (
            <p role="status" className="mt-1 text-[12.5px] leading-relaxed text-fg-3">
              Your message is on its way to the developer.
            </p>
          ) : (
            <form onSubmit={submit} className="mt-2 flex flex-col gap-2">
              <textarea
                autoFocus
                rows={4}
                maxLength={MAX_LENGTH}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="A missing feature, a bug, anything"
                aria-label="Message to the developer"
                className="block w-full resize-none rounded-lg border border-line bg-surface-3 px-3 py-2 text-[13.5px] leading-normal text-fg outline-none placeholder:text-fg-4 focus:border-line-strong"
              />
              {!email && (
                <input
                  type="email"
                  autoComplete="email"
                  value={replyTo}
                  onChange={(e) => setReplyTo(e.target.value)}
                  placeholder="Your email, if you want a reply"
                  aria-label="Your email (optional)"
                  className={input}
                />
              )}
              {error && (
                <p role="alert" className="text-[12.5px] text-danger">
                  {error}
                </p>
              )}
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 text-[11.5px] leading-snug text-fg-4">{email ? "Your account email is included, for replies." : "Emailed to the developer."}</p>
                <button type="submit" disabled={state === "sending" || !message.trim()} className={`${solid} shrink-0`}>
                  {state === "sending" ? "Sending…" : "Send"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
      <button
        ref={bot}
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Send feedback to the developer"
        title="Send feedback to the developer"
        className="bot block size-12 rounded-full focus-visible:ring-2 focus-visible:ring-amber/50 focus-visible:outline-none"
      >
        <PixelBot />
      </button>
    </div>
  );
}

/** A bot's face in a circle, drawn on a 16×16 pixel grid. */
function PixelBot() {
  return (
    <svg viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden className="size-full">
      <path fill="var(--surface-4)" d="M5 0h6v1h2v1h1v1h1v2h1v6h-1v2h-1v1h-1v1h-2v1h-6v-1h-2v-1h-1v-1h-1v-2h-1v-6h1v-2h1v-1h1v-1h2z" />
      {/* ring */}
      <path
        fill="var(--amber)"
        d="M5 0h6v1h-6zM3 1h2v1h-2zM11 1h2v1h-2zM2 2h1v1h-1zM13 2h1v1h-1zM1 3h1v2h-1zM14 3h1v2h-1zM0 5h1v6h-1zM15 5h1v6h-1zM1 11h1v2h-1zM14 11h1v2h-1zM2 13h1v1h-1zM13 13h1v1h-1zM3 14h2v1h-2zM11 14h2v1h-2zM5 15h6v1h-6z"
      />
      {/* antenna */}
      <path fill="var(--amber)" d="M7 2h2v1h-2z" />
      {/* stem, head, ears */}
      <path fill="var(--fg)" d="M7 3h2v1h-2zM5 4h6v1h-6zM4 5h8v6h-8zM5 11h6v1h-6zM3 7h1v2h-1zM12 7h1v2h-1z" />
      <path className="bot-eyes" fill="var(--bg)" d="M5 6h2v2h-2zM9 6h2v2h-2z" />
      <path fill="var(--bg)" d="M6 9h4v1h-4z" />
    </svg>
  );
}
