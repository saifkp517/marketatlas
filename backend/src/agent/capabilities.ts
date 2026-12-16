/**
 * What the chat agent can do, as native tools: searchNews over the shared headline corpus. A
 * capability has a JSON schema the model sees, a flag saying whether its results are evidence
 * (headlines the answer must cite), and a handler that runs in this process. The step budget
 * lives here too: the CLI has no turn limit, so a call past the budget is refused with
 * "answer now".
 */
import type { Pool } from 'pg';
import { SEARCH_LIMIT } from './rules/core';
import { Registry } from './citations';
import { searchCorpus } from '../storage/search';

export interface CallTrace {
  tool: string;
  args: unknown;
  ms: number;
  error?: string;
  /** Characters of the result. */
  chars?: number;
  /** The text the model was shown (for the admin chat log; never sent to clients). */
  result?: string;
}

/** One searchNews call's results, stored whole with the reply so the table and its CSV export
 * survive the corpus rolling past them. */
export interface HeadlineTable {
  panel: 'headlines';
  /** The question as searched, without its time phrase. */
  topic: string;
  days: number;
  from: string;
  to: string;
  rows: HeadlineRow[];
}

export interface HeadlineRow {
  /** Citation number: [n] in the reply is this row. */
  n: number;
  title: string;
  outlet: string;
  url: string;
  publishedAt: string;
  /** Articles that ran this headline. */
  copies: number;
  /** Similarity to the question, 0 to 1. */
  match: number;
}

/** One agent turn's state, shared by every tool call of the turn. */
export interface TurnCtx {
  db: Pick<Pool, 'query'>;
  reg: Registry;
  /** Tool calls allowed in this turn. */
  maxCalls: number;
  trace: CallTrace[];
  /** Called after each tool call (progress for scripts and streams). */
  onCall?: (c: CallTrace) => void;
  /** Result tables of the turn's searches, in call order (shown inline with the reply). */
  charts?: HeadlineTable[];
  /** Called as soon as a search returns (streams the table before the text is done). */
  onChart?: (c: HeadlineTable) => void;
  /** Workspace the searches are logged against. */
  orgId?: string;
}

export interface Capability {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Results are headlines: an answer that uses them is held to the citation check. */
  evidence: boolean;
  run(t: TurnCtx, args: Record<string, unknown>): Promise<string>;
}

const INT = (d: string) => ({ type: 'integer', description: d });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/** Searches the corpus for the chat, logs the query against the workspace, numbers the headlines
 * in the session's registry, and returns them as a table. */
export async function searchTable(
  db: Pick<Pool, 'query'>,
  orgId: string | undefined,
  reg: Registry,
  question: string,
  o: { days?: number; k: number },
): Promise<{ table: HeadlineTable; shown: { n: number }[] }> {
  const r = await searchCorpus(question, o);
  if (r.query_id && orgId)
    await db.query(
      `UPDATE corpus_query SET organization_id = $2, source = 'chat' WHERE id = $1`,
      [r.query_id, orgId],
    );
  if (r.error) throw new Error(`the search failed: ${r.error}`);
  const shown = reg.present(
    r.results.map((h) => ({
      url: h.url,
      title: h.title,
      outlet: h.source,
      ts: h.published_at,
      copies: h.copies,
    })),
  ) as { n: number }[];
  return {
    shown,
    table: {
      panel: 'headlines',
      topic: r.topic,
      days: r.days,
      from: r.from,
      to: r.to,
      rows: r.results.map((h, i) => ({
        n: shown[i].n,
        title: h.title,
        outlet: h.source,
        url: h.url,
        publishedAt: h.published_at,
        copies: h.copies,
        match: h.cosine,
      })),
    },
  };
}

/** The steward's one tool: the shared 15-day headline corpus. The user gets the rows as a table
 * (with CSV export); the model gets the same rows numbered, to write a short cited summary. */
export const SEARCH_CAPABILITIES: Capability[] = [
  {
    name: 'searchNews',
    description:
      'Search the last 15 days of English news headlines worldwide, all topics, by meaning. The user sees the results as a ' +
      'table under your reply, with a CSV export. Results are the closest headlines, best first, so the tail can be off topic: ' +
      'read the titles. Each has n (its citation number), title, outlet, ts and copies (articles that ran it).',
    inputSchema: obj(
      {
        question: {
          type: 'string',
          description:
            'what to find, in plain English and complete on its own, e.g. "tanker attacks near Fujairah". No dates: use days',
        },
        days: INT('look back this many days, 1 to 15 (default 15)'),
        limit: INT(
          `headlines to return, default ${SEARCH_LIMIT.default}, max ${SEARCH_LIMIT.max}`,
        ),
      },
      ['question'],
    ),
    evidence: true,
    async run(t, a) {
      const question = (typeof a.question === 'string' ? a.question : '')
        .trim()
        .slice(0, 300);
      if (question.length < 3) throw new Error('question is too short');
      const limit = Math.round(Number(a.limit)) || SEARCH_LIMIT.default;
      const { table, shown } = await searchTable(
        t.db,
        t.orgId,
        t.reg,
        question,
        {
          days: Number(a.days) || undefined,
          k: Math.min(SEARCH_LIMIT.max, Math.max(1, limit)),
        },
      );
      // a retry after a failed citation check can run the same search again
      const again = t.charts?.some(
        (c) =>
          c.topic === table.topic &&
          c.days === table.days &&
          c.rows.length === table.rows.length,
      );
      if (table.rows.length && !again) {
        (t.charts ??= []).push(table);
        t.onChart?.(table);
      }
      const text = JSON.stringify(
        t.reg.present({ days: table.days, returned: shown.length }),
      ).replace(/}$/, `,"headlines":${JSON.stringify(shown)}}`);
      t.reg.markShown(text);
      return text;
    },
  },
];

/** Runs one capability for the model: budget, trace and errors as text the model can read. */
export async function callCapability(
  t: TurnCtx,
  caps: Capability[],
  name: string,
  args: unknown,
): Promise<{ text: string; isError: boolean }> {
  const a = (
    args && typeof args === 'object' && !Array.isArray(args) ? args : {}
  ) as Record<string, unknown>;
  const t0 = Date.now();
  const done = (c: CallTrace) => {
    t.trace.push(c);
    t.onCall?.(c);
  };
  const cap = caps.find((c) => c.name === name);
  if (!cap) {
    const error = `unknown tool "${name}"`;
    done({ tool: name, args: a, ms: 0, error });
    return { text: error, isError: true };
  }
  if (t.trace.length >= t.maxCalls) {
    const error = `tool budget of ${t.maxCalls} calls used: answer now from what you have, and say what you could not check`;
    done({ tool: name, args: a, ms: 0, error });
    return { text: error, isError: true };
  }
  try {
    const text = await cap.run(t, a);
    done({
      tool: name,
      args: a,
      ms: Date.now() - t0,
      chars: text.length,
      result: text,
    });
    return { text, isError: false };
  } catch (e) {
    const error = (e as Error).message;
    done({ tool: name, args: a, ms: Date.now() - t0, error });
    return { text: error, isError: true };
  }
}

/** True when the turn called a tool whose results are evidence. */
export const usedEvidence = (t: TurnCtx, caps: Capability[]) =>
  t.trace.some(
    (c) => !c.error && caps.find((x) => x.name === c.tool)?.evidence,
  );

/** The turn's capabilities as an MCP handler (what the CLI sees and calls). */
export const mcpHandler = (t: TurnCtx, caps: Capability[]) => ({
  tools: caps.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  })),
  call: (name: string, args: unknown) => callCapability(t, caps, name, args),
});
