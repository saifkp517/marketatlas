/**
 * One turn of the conversational agent: the CLI decides whether to call tools (capabilities.ts)
 * and what to say; code then checks the reply (check.ts) only if it rests on evidence. A failed
 * check is sent back once in the same turn, with the same registry and a few more tool calls;
 * the second reply is kept either way, flagged.
 *
 * The Registry is passed in so a session can keep one across turns: [n] in an earlier answer
 * then still means the same headline.
 */
import type { Pool } from 'pg';
import type { SearchEvent } from '../llm/claude-agent';
import { AgentRunner, cliRunner } from '../llm/claude-agent';
import { apiRunner } from '../llm/anthropic-api';
import { isProduction } from '../llm/backend';
import {
  CallTrace,
  Capability,
  HeadlineTable,
  mcpHandler,
  TurnCtx,
  usedEvidence,
} from './capabilities';
import { AnswerCheck, checkAnswer, renderReply } from './check';
import { Registry, ResearchSource } from './citations';

export const AGENT_CONFIG = {
  /** Earlier messages sent with each turn. */
  historyMessages: 12,
  /** Characters kept of each earlier message. */
  historyChars: 4_000,
  /** Extra tool calls allowed when a failed check is sent back. */
  retryCalls: 4,
  timeoutMs: 600_000,
};

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface TurnResult {
  text: string;
  /** The reply with [n] as markdown links. */
  rendered: string;
  check: AnswerCheck;
  /** Headlines the reply cites. */
  sources: ResearchSource[];
  trace: CallTrace[];
  /** CLI runs: 1, or 2 after a failed check. */
  attempts: number;
  model: string;
  usage: Record<string, number>;
  costUsd: number;
  /** Result tables to show inline with the reply. */
  charts: HeadlineTable[];
}

export interface TurnOptions {
  history?: ChatMessage[];
  /** The session's registry; a fresh one when absent. */
  reg?: Registry;
  runner?: AgentRunner;
  model: string;
  capabilities: Capability[];
  /** The system prompt. */
  system: string;
  /** Tool calls allowed in the turn. */
  maxCalls: number;
  /** Workspace the searches are logged against. */
  orgId?: string;
  signal?: AbortSignal;
  onCall?: (c: CallTrace) => void;
  /** Streams the reply as it is written (see AgentTurn.onText). */
  onText?: (delta: string | null) => void;
  onSearch?: (e: SearchEvent) => void;
  /** A search returned: its table can be drawn before the reply is done. */
  onChart?: (c: HeadlineTable) => void;
}

/** The user side of a turn: earlier messages (context) and the new one. */
export function turnPrompt(
  message: string,
  history: ChatMessage[] = [],
): string {
  const recent = history.slice(-AGENT_CONFIG.historyMessages);
  if (!recent.length) return message;
  const clip = (s: string) =>
    s.length > AGENT_CONFIG.historyChars
      ? s.slice(0, AGENT_CONFIG.historyChars) + ' …[cut]'
      : s;
  return [
    'CONVERSATION SO FAR (oldest first; [n] in your earlier answers still refer to the same headlines):',
    ...recent.map(
      (m) => `${m.role === 'user' ? 'USER' : 'YOU'}: ${clip(m.text)}`,
    ),
    '',
    'NEW MESSAGE FROM THE USER:',
    message,
  ].join('\n');
}

export async function runAgentTurn(
  db: Pick<Pool, 'query'>,
  message: string,
  o: TurnOptions,
): Promise<TurnResult> {
  const runner = o.runner ?? (isProduction() ? apiRunner : cliRunner);
  const { model, capabilities: caps, system } = o;
  const t: TurnCtx = {
    db,
    reg: o.reg ?? new Registry(),
    maxCalls: o.maxCalls,
    trace: [],
    onCall: o.onCall,
    charts: [],
    onChart: o.onChart,
    orgId: o.orgId,
  };
  const prompt = turnPrompt(message, o.history);
  const usage: Record<string, number> = {};
  let costUsd = 0;
  const run = async (p: string) => {
    const r = await runner.runTurn({
      model,
      system,
      prompt: p,
      tools: mcpHandler(t, caps),
      timeoutMs: AGENT_CONFIG.timeoutMs,
      signal: o.signal,
      onText: o.onText,
      onSearch: o.onSearch,
    });
    for (const [k, v] of Object.entries(r.usage))
      usage[k] = (usage[k] ?? 0) + v;
    costUsd += r.costUsd ?? 0;
    return r;
  };

  let r = await run(prompt);
  let check = checkAnswer({
    text: r.text,
    reg: t.reg,
    evidence: usedEvidence(t, caps),
    question: message,
  });
  let attempts = 1;
  if (!check.ok) {
    t.maxCalls = t.trace.length + AGENT_CONFIG.retryCalls;
    r = await run(
      [
        prompt,
        '',
        'YOUR ANSWER (not shown to the user yet):',
        r.text.trim(),
        '',
        'The citation check rejected it:',
        ...check.problems.map((p) => `- ${p}`),
        'Reply again with the corrected full answer: cite headlines you were shown, drop numbers the results do not state, ' +
          'move what you cannot support to the Gaps line, or call tools for missing evidence. Earlier tool results are gone from ' +
          'this message, but the [n] numbers you were shown still exist.',
      ].join('\n'),
    );
    check = checkAnswer({
      text: r.text,
      reg: t.reg,
      evidence: usedEvidence(t, caps),
      question: message,
    });
    attempts = 2;
  }
  const cited = new Set(check.cited);
  return {
    text: r.text.trim(),
    rendered: renderReply(r.text.trim(), t.reg),
    check,
    sources: t.reg.sources.filter((s) => cited.has(s.n)),
    trace: t.trace,
    attempts,
    model,
    usage,
    costUsd,
    charts: t.charts ?? [],
  };
}
