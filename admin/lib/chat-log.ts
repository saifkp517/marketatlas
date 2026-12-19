import "server-only";
import { q } from "@/lib/db";

// The steward's turns, newest first: the user's message, the reply, the rule areas the router
// picked, and every tool call with its arguments and the text the model was shown
// (chat_message.trace; results are stored from 2026-12-09 on).

export type ToolCall = {
  tool: string;
  args: unknown;
  ms: number;
  error?: string;
  chars?: number;
  truncated?: boolean;
  result?: string;
};

/** Signed-in turns come from chat_message; guest turns from guest_turn (no session, no trace). */
export type Who = "all" | "signed-in" | "guest";

export type Turn = {
  id: string;
  guest: boolean;
  /** The workspace that chatted; null for a guest. */
  workspace: string | null;
  sessionId: string;
  session: string;
  project: string | null;
  at: string;
  question: string | null;
  answer: string;
  areas: string[] | null;
  model: string | null;
  costUsd: number | null;
  latencyMs: number | null;
  attempts: number | null;
  checkOk: boolean | null;
  trace: ToolCall[];
};

export async function getTurns(o: { session?: string; charts?: boolean; who?: Who; limit?: number }): Promise<Turn[]> {
  const who = o.session ? "signed-in" : (o.who ?? "all");
  const where = ["a.role = 'assistant'"];
  const params: unknown[] = [];
  if (o.session) {
    params.push(o.session);
    where.push(`a.session_id = $${params.length}`);
  }
  if (o.charts) where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(a.trace) c WHERE starts_with(c->>'tool', 'chart_'))`);
  // guests never call chart tools, so "with charts" shows signed-in turns only
  const withGuests = who !== "signed-in" && !o.charts;
  const parts: string[] = [];
  if (who !== "guest")
    parts.push(`SELECT a.id::text, false AS guest, a.session_id::text, s.title, o.name AS workspace, p.name AS project, a.created_at,
            u.text AS question, a.text AS answer, a.areas, a.model, a.cost_usd, a.latency_ms, a.attempts,
            a."check" ->> 'ok' AS check_ok, a.trace
       FROM chat_message a
       JOIN chat_session s ON s.id = a.session_id
       LEFT JOIN organization o ON o.id = s.organization_id
       LEFT JOIN project p ON p.id = s.project_id
       LEFT JOIN chat_message u ON u.session_id = a.session_id AND u.seq = a.seq - 1 AND u.role = 'user'
      WHERE ${where.join(" AND ")}`);
  if (withGuests)
    parts.push(`SELECT g.id::text, true, NULL, NULL, NULL, NULL, g.created_at, g.question, g.reply, NULL::text[], g.model,
            g.cost_usd, g.latency_ms, NULL::int, NULL, NULL::jsonb
       FROM guest_turn g`);
  if (!parts.length) return [];
  params.push(o.limit ?? 50);
  const rows = await q(`${parts.map((x) => `(${x})`).join(" UNION ALL ")} ORDER BY created_at DESC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: String(r.id),
    guest: r.guest === true,
    workspace: (r.workspace as string | null) ?? null,
    sessionId: (r.session_id as string | null) ?? "",
    session: r.guest ? "Guest" : ((r.title as string | null) ?? "Untitled chat"),
    project: (r.project as string | null) ?? null,
    at: (r.created_at as Date).toISOString(),
    question: (r.question as string | null) ?? null,
    answer: String(r.answer),
    areas: (r.areas as string[] | null) ?? null,
    model: (r.model as string | null) ?? null,
    costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
    latencyMs: r.latency_ms === null ? null : Number(r.latency_ms),
    attempts: r.attempts === null ? null : Number(r.attempts),
    checkOk: r.check_ok === null ? null : r.check_ok === "true",
    trace: (r.trace as ToolCall[] | null) ?? [],
  }));
}
