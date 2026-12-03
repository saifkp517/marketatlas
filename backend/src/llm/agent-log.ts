/**
 * Saves one chat turn with an LLM agent to agent_log (schema.ts): the user, their message, the
 * reply, everything MarketAtlas handed the model (trace), tokens and timing. A failed insert is
 * logged and never breaks the chat.
 */
import { Logger } from '@nestjs/common';
import { db, schema } from '../db/client';

const log = new Logger('AgentLog');

export type AgentLogRow = typeof schema.agentLog.$inferInsert;

export async function logAgentTurn(row: AgentLogRow): Promise<void> {
  try {
    await db.insert(schema.agentLog).values(row);
  } catch (e) {
    log.warn(`could not save ${row.agent} turn: ${(e as Error).message}`);
  }
}
