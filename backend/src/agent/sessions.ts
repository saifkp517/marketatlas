/**
 * Chat sessions, their messages and their research jobs (tables chat_session, chat_message,
 * research_job). Plain SQL on a pg pool, like the rest of the pipeline. A job's status only
 * moves forward: queued -> running -> done | failed, and queued | running -> cancelled; a job
 * cancelled while running stays cancelled when its runner finishes (finishJob is a no-op then).
 */
import type { Pool } from 'pg';
import { Registry, RegistrySnapshot } from './citations';
import type { ChatMessage, TurnResult } from './turn';

type Q = Pick<Pool, 'query'>;

export interface SessionRow {
  id: string;
  organizationId: string;
  /** The project the chat is looking at; null until one is picked. */
  projectId: string | null;
  title: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** plan_watcher is the only kind run now; research and project rows are from before. */
export type JobKind = 'plan_watcher' | 'research' | 'project';

export interface JobRow {
  id: string;
  sessionId: string;
  /** The project a research job reads; null for project jobs. */
  projectId: string | null;
  kind: JobKind;
  question: string;
  spec: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  status: JobStatus;
  model: string;
  text: string | null;
  rendered: string | null;
  sources: unknown[] | null;
  check: Record<string, unknown> | null;
  costUsd: number | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  deliveredAt: string | null;
}

const iso = (d: unknown) =>
  d instanceof Date ? d.toISOString() : d == null ? null : String(d);

const session = (r: any): SessionRow => ({
  id: r.id,
  organizationId: r.organization_id,
  projectId: r.project_id,
  title: r.title,
  createdBy: r.created_by,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

const job = (r: any): JobRow => ({
  id: r.id,
  sessionId: r.session_id,
  projectId: r.project_id,
  kind: r.kind,
  question: r.question,
  spec: r.spec,
  result: r.result,
  status: r.status,
  model: r.model,
  text: r.text,
  rendered: r.rendered,
  sources: r.sources,
  check: r.check,
  costUsd: r.cost_usd,
  error: r.error,
  createdAt: iso(r.created_at)!,
  startedAt: iso(r.started_at),
  finishedAt: iso(r.finished_at),
  deliveredAt: iso(r.delivered_at),
});

// ---------------------------------------------------------------------------------------------
// sessions

export async function createSession(
  db: Q,
  a: {
    organizationId: string;
    projectId?: string | null;
    createdBy?: string | null;
    title?: string | null;
  },
): Promise<SessionRow> {
  const { rows } = await db.query(
    `INSERT INTO chat_session (organization_id, project_id, created_by, title) VALUES ($1, $2, $3, $4) RETURNING *`,
    [
      a.organizationId,
      a.projectId ?? null,
      a.createdBy ?? null,
      a.title ?? null,
    ],
  );
  return session(rows[0]);
}

/** A session's citation registries, one per project: [n] name a headline of one project only. */
export type ProjectRegistries = Map<string, Registry>;

/** Stored as {projects: {<id>: snapshot}}; a session from before workspaces held one snapshot,
 * which belongs to its project. */
function restoreRegistries(
  raw: any,
  projectId: string | null,
): ProjectRegistries {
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
): Promise<(SessionRow & { registries: ProjectRegistries }) | null> {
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

/** The user's sessions of a workspace, or only those looking at one project. */
export async function listSessions(
  db: Q,
  a: {
    organizationId: string;
    projectId?: string | null;
    createdBy?: string | null;
  },
): Promise<SessionRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM chat_session
      WHERE organization_id = $1 AND archived_at IS NULL AND ($2::text IS NULL OR created_by = $2)
        AND ($3::uuid IS NULL OR project_id = $3)
      ORDER BY updated_at DESC LIMIT 100`,
    [a.organizationId, a.createdBy ?? null, a.projectId ?? null],
  );
  return rows.map(session);
}

export async function saveRegistries(
  db: Q,
  sessionId: string,
  regs: ProjectRegistries,
): Promise<void> {
  const projects = Object.fromEntries(
    [...regs].map(([id, r]) => [id, r.snapshot()]),
  );
  await db.query(
    `UPDATE chat_session SET registry = $2, updated_at = now() WHERE id = $1`,
    [sessionId, JSON.stringify({ projects })],
  );
}

/** Points the session at a project (switchProject). */
export async function setSessionProject(
  db: Q,
  sessionId: string,
  projectId: string,
): Promise<void> {
  await db.query(
    `UPDATE chat_session SET project_id = $2, updated_at = now() WHERE id = $1`,
    [sessionId, projectId],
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

/** Deletes a chat with its messages and jobs (cascade). */
export async function deleteSession(db: Q, id: string): Promise<void> {
  await db.query(`DELETE FROM chat_session WHERE id = $1`, [id]);
}

/** Deletes the chats past CHAT_KEEP_DAYS, with their messages and jobs (cascade). */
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

// ---------------------------------------------------------------------------------------------
// research jobs

export async function createJob(
  db: Q,
  a: {
    sessionId: string;
    projectId?: string | null;
    question: string;
    model: string;
    kind?: JobKind;
    spec?: Record<string, unknown>;
  },
): Promise<JobRow> {
  const { rows } = await db.query(
    `INSERT INTO research_job (session_id, project_id, question, model, kind, spec) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [
      a.sessionId,
      a.projectId ?? null,
      a.question,
      a.model,
      a.kind ?? 'plan_watcher',
      a.spec ? JSON.stringify(a.spec) : null,
    ],
  );
  return job(rows[0]);
}

export async function getJob(db: Q, id: string): Promise<JobRow | null> {
  const { rows } = await db.query(`SELECT * FROM research_job WHERE id = $1`, [
    id,
  ]);
  return rows[0] ? job(rows[0]) : null;
}

export async function listJobs(db: Q, sessionId: string): Promise<JobRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM research_job WHERE session_id = $1 ORDER BY created_at`,
    [sessionId],
  );
  return rows.map(job);
}

/** queued -> running; false when the job was cancelled before it started. */
export async function startJob(db: Q, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE research_job SET status = 'running', started_at = now() WHERE id = $1 AND status = 'queued'`,
    [id],
  );
  return rowCount === 1;
}

/** running -> done | failed; false (nothing written) when the job was cancelled meanwhile. */
export async function finishJob(
  db: Q,
  id: string,
  r:
    | {
        text: string;
        result: Record<string, unknown>;
        usage: Record<string, number>;
      }
    | { error: string },
): Promise<boolean> {
  const params =
    'text' in r
      ? [
          id,
          'done',
          r.text,
          JSON.stringify(r.result),
          JSON.stringify(r.usage),
          null,
        ]
      : [id, 'failed', null, null, null, r.error];
  const { rowCount } = await db.query(
    `UPDATE research_job SET status = $2, text = $3, result = $4, usage = $5, error = $6, finished_at = now()
      WHERE id = $1 AND status = 'running'`,
    params,
  );
  return rowCount === 1;
}

/** A running job's live progress (result.progress), for the chat; finishJob replaces it. */
export async function setProgress(
  db: Q,
  id: string,
  progress: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `UPDATE research_job SET result = jsonb_build_object('progress', $2::jsonb) WHERE id = $1 AND status = 'running'`,
    [id, JSON.stringify({ ...progress, at: new Date().toISOString() })],
  );
}

/** queued | running -> cancelled; false when the job had already ended. */
export async function cancelJob(db: Q, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE research_job SET status = 'cancelled', finished_at = now()
      WHERE id = $1 AND status IN ('queued', 'running')`,
    [id],
  );
  return rowCount === 1;
}

/** Ended jobs the front agent has not told the user about yet. */
export async function undeliveredJobs(
  db: Q,
  sessionId: string,
): Promise<JobRow[]> {
  const { rows } = await db.query(
    `SELECT * FROM research_job
      WHERE session_id = $1 AND status IN ('done', 'failed') AND delivered_at IS NULL
      ORDER BY finished_at`,
    [sessionId],
  );
  return rows.map(job);
}

export async function markDelivered(db: Q, ids: string[]): Promise<void> {
  if (ids.length)
    await db.query(
      `UPDATE research_job SET delivered_at = now() WHERE id = ANY($1::uuid[])`,
      [ids],
    );
}

/** Jobs left queued or running by a process that is gone: marked failed (call at startup). */
export async function recoverJobs(db: Q): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE research_job SET status = 'failed', error = 'interrupted: the server restarted', finished_at = now()
      WHERE status IN ('queued', 'running')`,
  );
  return rowCount ?? 0;
}

/**
 * The live citation registries of each session, one per project the session has looked at,
 * shared by the steward's turns and the chef's jobs in this process (one object per session and
 * project, so their [n] never collide and never mix projects), saved after each turn or job.
 */
export class SessionRegistries {
  private live = new Map<string, Promise<ProjectRegistries>>();
  constructor(private db: Q) {}

  private all(sessionId: string): Promise<ProjectRegistries> {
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

  async get(sessionId: string, projectId: string): Promise<Registry> {
    const regs = await this.all(sessionId);
    let reg = regs.get(projectId);
    if (!reg) regs.set(projectId, (reg = new Registry()));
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
