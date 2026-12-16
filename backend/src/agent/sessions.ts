/**
 * Chat sessions and their messages (tables chat_session, chat_message). Plain SQL on a pg pool.
 */
import type { Pool } from 'pg';
import { Registry, RegistrySnapshot } from './citations';
import type { ChatMessage, TurnResult } from './turn';

type Q = Pick<Pool, 'query'>;

export interface SessionRow {
  id: string;
  organizationId: string;
  title: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

const iso = (d: unknown) =>
  d instanceof Date ? d.toISOString() : d == null ? null : String(d);

const session = (r: any): SessionRow => ({
  id: r.id,
  organizationId: r.organization_id,
  title: r.title,
  createdBy: r.created_by,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

// ---------------------------------------------------------------------------------------------
// sessions

export async function createSession(
  db: Q,
  a: {
    organizationId: string;
    createdBy?: string | null;
    title?: string | null;
  },
): Promise<SessionRow> {
  const { rows } = await db.query(
    `INSERT INTO chat_session (organization_id, created_by, title) VALUES ($1, $2, $3) RETURNING *`,
    [a.organizationId, a.createdBy ?? null, a.title ?? null],
  );
  return session(rows[0]);
}

/** A session's citation registries by key (see SessionRegistries). */
export type Registries = Map<string, Registry>;

/** Stored as {projects: {<id>: snapshot}}; a session from before workspaces held one snapshot,
 * which belongs to its project. */
function restoreRegistries(raw: any, projectId: string | null): Registries {
  if (Array.isArray(raw?.sources))
    return new Map(
      projectId ? [[projectId, Registry.restore(raw as RegistrySnapshot)]] : [],
    );
  return new Map(
    Object.entries(
      (raw?.projects ?? {}) as Record<string, RegistrySnapshot>,
    ).map(([id, x]) => [id, Registry.restore(x)]),
  );
}

export async function getSession(
  db: Q,
  id: string,
): Promise<(SessionRow & { registries: Registries }) | null> {
  const { rows } = await db.query(
    `SELECT * FROM chat_session WHERE id = $1 AND archived_at IS NULL`,
    [id],
  );
  if (!rows[0]) return null;
  return {
    ...session(rows[0]),
    registries: restoreRegistries(rows[0].registry, rows[0].project_id),
  };
}

/** The user's sessions of a workspace. */
export async function listSessions(
  db: Q,
  a: {
    organizationId: string;
    createdBy?: string | null;
  },
): Promise<SessionRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM chat_session
      WHERE organization_id = $1 AND archived_at IS NULL AND ($2::text IS NULL OR created_by = $2)
      ORDER BY updated_at DESC LIMIT 100`,
    [a.organizationId, a.createdBy ?? null],
  );
  return rows.map(session);
}

export async function saveRegistries(
  db: Q,
  sessionId: string,
  regs: Registries,
): Promise<void> {
  const projects = Object.fromEntries(
    [...regs].map(([id, r]) => [id, r.snapshot()]),
  );
  await db.query(
    `UPDATE chat_session SET registry = $2, updated_at = now() WHERE id = $1`,
    [sessionId, JSON.stringify({ projects })],
  );
}

export async function setTitle(
  db: Q,
  sessionId: string,
  title: string,
): Promise<void> {
  await db.query(
    `UPDATE chat_session SET title = $2 WHERE id = $1 AND title IS NULL`,
    [sessionId, title],
  );
}

/** Chats are kept this long after their last message. */
export const CHAT_KEEP_DAYS = 10;

/** Deletes a chat with its messages (cascade). */
export async function deleteSession(db: Q, id: string): Promise<void> {
  await db.query(`DELETE FROM chat_session WHERE id = $1`, [id]);
}

/** Deletes the chats past CHAT_KEEP_DAYS, with their messages (cascade). */
export async function deleteOldSessions(db: Q): Promise<number> {
  const { rowCount } = await db.query(
    `DELETE FROM chat_session WHERE updated_at < now() - $1 * interval '1 day'`,
    [CHAT_KEEP_DAYS],
  );
  return rowCount ?? 0;
}

// ---------------------------------------------------------------------------------------------
// messages

/** Appends a message at the next seq; returns the seq. */
export async function appendMessage(
  db: Q,
  sessionId: string,
  m: ChatMessage & { turn?: TurnResult; latencyMs?: number; areas?: string[] },
): Promise<number> {
  const t = m.turn;
  const { rows } = await db.query(
    `INSERT INTO chat_message (session_id, seq, role, text, rendered, sources, trace, "check", model, usage, cost_usd, latency_ms, attempts, areas, charts)
     SELECT $1, coalesce(max(seq), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
       FROM chat_message WHERE session_id = $1
     RETURNING seq`,
    [
      sessionId,
      m.role,
      m.text,
      t?.rendered ?? null,
      t ? JSON.stringify(t.sources) : null,
      t ? JSON.stringify(t.trace) : null,
      t?.check.checked ? JSON.stringify(t.check) : null,
      t?.model ?? null,
      t ? JSON.stringify(t.usage) : null,
      t?.costUsd ?? null,
      m.latencyMs ?? null,
      t?.attempts ?? null,
      m.areas ?? null,
      t?.charts?.length ? JSON.stringify(t.charts) : null,
    ],
  );
  await db.query(`UPDATE chat_session SET updated_at = now() WHERE id = $1`, [
    sessionId,
  ]);
  return rows[0].seq;
}

/** One chart of a stored message, or null. */
export async function getChart(
  db: Q,
  sessionId: string,
  seq: number,
  index: number,
): Promise<unknown> {
  const { rows } = await db.query(
    `SELECT charts -> $3::int AS chart FROM chat_message WHERE session_id = $1 AND seq = $2`,
    [sessionId, seq, index],
  );
  return rows[0]?.chart ?? null;
}

export async function setChart(
  db: Q,
  sessionId: string,
  seq: number,
  index: number,
  chart: unknown,
): Promise<void> {
  await db.query(
    `UPDATE chat_message SET charts = jsonb_set(charts, ARRAY[$3::text], $4::jsonb, false)
      WHERE session_id = $1 AND seq = $2`,
    [sessionId, seq, String(index), JSON.stringify(chart)],
  );
}

export interface StoredMessage extends ChatMessage {
  seq: number;
  rendered: string | null;
  sources: unknown[] | null;
  check: Record<string, unknown> | null;
  model: string | null;
  /** Charts shown inline with the reply (agent/capabilities.ts ChartSpec). */
  charts: unknown[] | null;
  createdAt: string;
}

/** The last `limit` messages, oldest first. */
export async function loadMessages(
  db: Q,
  sessionId: string,
  limit = 200,
): Promise<StoredMessage[]> {
  const { rows } = await db.query(
    `SELECT * FROM (SELECT * FROM chat_message WHERE session_id = $1 ORDER BY seq DESC LIMIT $2) m ORDER BY seq`,
    [sessionId, limit],
  );
  return rows.map((r) => ({
    seq: r.seq,
    role: r.role,
    text: r.text,
    rendered: r.rendered,
    sources: r.sources,
    check: r.check,
    model: r.model,
    charts: r.charts ?? null,
    createdAt: iso(r.created_at)!,
  }));
}

/**
 * The live citation registries of each session (one object per session in this process, so their
 * [n] never collide), saved after each turn. Keyed inside a session by what they number: the
 * corpus, plus projects in sessions from before projects were removed.
 */
export class SessionRegistries {
  private live = new Map<string, Promise<Registries>>();
  constructor(private db: Q) {}

  private all(sessionId: string): Promise<Registries> {
    let r = this.live.get(sessionId);
    if (!r) {
      r = getSession(this.db, sessionId).then((s) => {
        if (!s) throw new Error(`no chat session ${sessionId}`);
        return s.registries;
      });
      r.catch(() => this.live.delete(sessionId));
      this.live.set(sessionId, r);
    }
    return r;
  }

  async get(sessionId: string, key: string): Promise<Registry> {
    const regs = await this.all(sessionId);
    let reg = regs.get(key);
    if (!reg) regs.set(key, (reg = new Registry()));
    return reg;
  }

  forget(sessionId: string) {
    this.live.delete(sessionId);
  }

  async save(sessionId: string): Promise<void> {
    const r = this.live.get(sessionId);
    if (r) await saveRegistries(this.db, sessionId, await r);
  }
}
