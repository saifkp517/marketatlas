import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  HttpCode,
  HttpException,
  Logger,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { turnSummary } from './agent-chat.service';
import { SEARCH_CAPABILITIES } from './capabilities';
import { GuestBusy, GuestLimit, GuestLimited } from './guest-limit';
import { sendTurn, TurnEvents } from './reply-stream';
import { core } from './rules/core';
import { STEWARD_CONFIG } from './steward';
import { ChatMessage, runAgentTurn, TurnResult } from './turn';
import { pool } from '../db/client';

export class GuestMessageBody {
  message!: string;
  /** Earlier messages of this visit, oldest first, as the browser holds them. */
  history?: ChatMessage[];
}

const GUEST_RULES =
  'This user is not signed in: their tables have no "Re-run". For more rows than shown, they can ask for a number.';

/** Earlier messages as the browser sent them. Citation numbers are cut: each guest turn numbers
 * its headlines from 1 again, so an old [n] would point at the wrong one. */
export const guestHistory = (raw: unknown): ChatMessage[] =>
  (Array.isArray(raw) ? (raw as Partial<ChatMessage>[]) : []).flatMap((m) =>
    (m?.role === 'user' || m?.role === 'assistant') &&
    typeof m.text === 'string'
      ? [
          {
            role: m.role,
            text:
              m.role === 'assistant'
                ? m.text.replace(/ ?\[\d+(?:\s*,\s*\d+)*\]/g, '')
                : m.text,
          },
        ]
      : [],
  );

/** Behind Vercel the visitor is in x-real-ip (see auth.ts). */
const visitorOf = (req: Request) =>
  String(req.headers['x-real-ip'] ?? req.socket.remoteAddress ?? 'unknown');

// The chat without an account: the same search and agent, limited per day. The visitor can't reopen
// it; each question and reply is saved (guest_turn) for the owner to read.
@ApiTags('chat')
@Controller('api/chat/guest')
export class GuestChatController {
  private readonly limit = new GuestLimit();
  private readonly log = new Logger(GuestChatController.name);

  @Post()
  @HttpCode(200)
  async send(
    @Req() req: Request,
    @Body() body: GuestMessageBody,
    @Query('stream') stream: string | undefined,
    @Res() res: Response,
  ) {
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message)
      throw new BadRequestException({ message: 'message is required.' });
    let done: () => void;
    try {
      done = this.limit.take(visitorOf(req));
    } catch (e) {
      if (e instanceof GuestLimited)
        throw new HttpException({ message: e.message }, 429);
      if (e instanceof GuestBusy)
        throw new ConflictException({ message: e.message });
      throw e;
    }
    try {
      return await sendTurn(res, stream, (events) =>
        this.turn(message, guestHistory(body.history), events),
      );
    } finally {
      done();
    }
  }

  private async turn(
    message: string,
    history: ChatMessage[],
    events: TurnEvents,
  ) {
    const t0 = Date.now();
    try {
      const turn = await runAgentTurn(pool, message, {
        history,
        model: STEWARD_CONFIG.model,
        system: [...core(), GUEST_RULES].join('\n'),
        maxCalls: STEWARD_CONFIG.maxCalls,
        capabilities: SEARCH_CAPABILITIES,
        ...events,
      });
      await this.save(message, turn, Date.now() - t0);
      return turnSummary(turn);
    } catch (e) {
      throw new BadGatewayException({
        message: `The answer could not be written: ${(e as Error).message}`,
      });
    }
  }

  /** A failed save is logged, not shown: the visitor still gets the reply. */
  private async save(question: string, turn: TurnResult, latencyMs: number) {
    try {
      await pool.query(
        `INSERT INTO guest_turn (question, reply, sources, model, cost_usd, latency_ms)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          question,
          turn.text,
          JSON.stringify(turn.sources),
          turn.model,
          turn.costUsd,
          latencyMs,
        ],
      );
    } catch (e) {
      this.log.warn(`guest turn not saved: ${(e as Error).message}`);
    }
  }
}
