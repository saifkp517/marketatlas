import posthog from "posthog-js";
import { isTable, type Turn } from "@/lib/chat";

// PostHog: session recordings, and what was said in chat. Nothing else is captured.
// Off unless NEXT_PUBLIC_POSTHOG_KEY is set.

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;

/** Invite links work as keys, and sign-in links carry an email: neither leaves the browser. */
export const scrubUrl = (url: string) =>
  url.replace(/((?:\/|%2F)invite(?:\/|%2F))[^/?&#%]+/gi, "$1hidden").replace(/([?&]email=)[^&#]+/gi, "$1hidden");

/** Scrubs the URL properties PostHog adds to an event ($current_url, $referrer, …). */
function scrubProps(props?: Record<string, unknown>) {
  if (!props) return;
  for (const [k, v] of Object.entries(props)) if (typeof v === "string" && /url|referrer|pathname/i.test(k)) props[k] = scrubUrl(v);
}

export function startAnalytics() {
  if (!key) return;
  posthog.init(key, {
    api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
    defaults: "2026-01-30",
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_performance: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    rageclick: false,
    disable_surveys: true,
    // Not used, and the flags request would send the page's address unscrubbed.
    advanced_disable_feature_flags: true,
    before_send: (event) => {
      if (event) [event.properties, event.$set, event.$set_once].forEach(scrubProps);
      return event;
    },
    session_recording: {
      // Fields are starred out, except the chat box (data-record). `ph-no-capture` hides a whole element.
      maskAllInputs: true,
      maskInputFn: (text, el) => (el?.closest("[data-record]") ? text : "*".repeat(text.length)),
      // also applied to the page addresses in a recording
      maskCapturedNetworkRequestFn: (request) => ({ ...request, name: request.name && scrubUrl(request.name) }),
    },
  });
}

/** Most headlines sent with a turn: a search can return 1,000. */
const MAX_HEADLINES = 50;

/** One chat turn: what the user typed and what they got back (a reply, or the error shown). */
export function captureTurn(t: { message: string; turn: Turn | null; error?: string; ms: number; chatId: string | null; guest: boolean }) {
  if (!key) return;
  const rows = (t.turn?.charts ?? []).filter(isTable).flatMap((c) => c.rows);
  posthog.capture("chat_turn", {
    message: t.message,
    reply: t.turn?.text ?? null,
    headlines: rows.slice(0, MAX_HEADLINES).map((r) => ({ title: r.title, outlet: r.outlet, link: r.url })),
    headlines_found: rows.length,
    error: t.error ?? null,
    ms: Math.round(t.ms),
    chat_id: t.chatId,
    guest: t.guest,
  });
}
