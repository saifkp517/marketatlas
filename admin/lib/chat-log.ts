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

export type Turn = {
  id: string;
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

export async function getTurns(o: { session?: string; charts?: boolean; limit?: number }): Promise<Turn[]> {
  const where = ["a.role = 'assistant'"];
  const params: unknown[] = [];
  if (o.session) {
    params.push(o.session);
    where.push(`a.session_id = $${params.length}`);
  }
  if (o.charts) where.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(a.trace) c WHERE starts_with(c->>'tool', 'chart_'))`);
  params.push(o.limit ?? 50);
  const rows = await q(
    `SELECT a.id, a.session_id, s.title, p.name AS project, a.created_at, u.text AS question, a.text AS answer,
            a.areas, a.model, a.cost_usd, a.latency_ms, a.attempts, a."check" ->> 'ok' AS check_ok, a.trace
       FROM chat_message a
       JOIN chat_session s ON s.id = a.session_id
       LEFT JOIN project p ON p.id = s.project_id
       LEFT JOIN chat_message u ON u.session_id = a.session_id AND u.seq = a.seq - 1 AND u.role = 'user'
      WHERE ${where.join(" AND ")}
      ORDER BY a.created_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: String(r.id),
    sessionId: String(r.session_id),
    session: (r.title as string | null) ?? "Untitled chat",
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
