import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { db, schema } from '../db/client';
import { logAgentTurn } from '../llm/agent-log';
import { newSetup, SetupState, setupTurn } from './agent';
import { applyUpdate, checkDraft, emptyDraft, summary, toConfig } from './draft';

export class SetupTurnBody {
  /** What the last answer returned; omit to start a new conversation. */
  state?: SetupState;
  message!: string;
}

export class SetupCreateBody {
  draft!: Record<string, unknown>;
}

const MAX_MESSAGE = 1000;

// The project setup agent (setup/agent.ts). The browser keeps the conversation state and sends
// it back each turn, so nothing is stored until the user approves and a draft project is made.
@ApiTags('setup')
@Controller('api/workspaces/:orgId/setup')
export class SetupController {
  @Post('turn')
  @HttpCode(200)
  async turn(@Req() req: Request, @Param('orgId') orgId: string, @Body() body: SetupTurnBody) {
    const me = await this.requireEditor(req, orgId);
    const msg = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!msg || msg.length > MAX_MESSAGE)
      throw new BadRequestException({ message: `message is required (at most ${MAX_MESSAGE} characters).` });
    const state: SetupState = body.state?.turns
      ? {
          turns: body.state.turns
            .filter((t) => (t?.role === 'user' || t?.role === 'agent') && typeof t.text === 'string')
            .slice(-30),
          // re-read through applyUpdate so only known fields survive
          draft: applyUpdate(emptyDraft(), (body.state.draft ?? {}) as unknown as Record<string, unknown>),
        }
      : newSetup();
    const history = state.turns.slice();
    const t0 = Date.now();
    try {
      const r = await setupTurn(state, msg);
      void logAgentTurn({
        agent: 'setup',
        userId: me.userId,
        organizationId: orgId,
        input: msg,
        output: r.reply,
        history,
        trace: r.trace,
        extra: { ready: r.ready, draft: state.draft },
        model: r.model,
        modelCalls: r.modelCalls,
        usage: r.usage,
        durationMs: Date.now() - t0,
      });
      return {
        state,
        reply: r.reply,
        ready: r.ready,
        summary: r.ready ? await summary(state.draft) : null,
      };
    } catch (e) {
      void logAgentTurn({
        agent: 'setup',
        userId: me.userId,
        organizationId: orgId,
        input: msg,
        history,
        durationMs: Date.now() - t0,
        error: (e as Error).message,
      });
      throw new BadGatewayException({ message: `The guide could not answer: ${(e as Error).message}` });
    }
  }

  /** Save an approved draft as a draft project (not launched; the setup editor launches it). */
  @Post('create')
  async create(@Req() req: Request, @Param('orgId') orgId: string, @Body() body: SetupCreateBody) {
    const me = await this.requireEditor(req, orgId);
    const d = applyUpdate(emptyDraft(), body?.draft ?? {});
    const problems = await checkDraft(d);
    if (problems.length) throw new BadRequestException({ message: `The project isn't complete: ${problems.join('; ')}` });
    const c = toConfig(d);
    const [p] = await db
      .insert(schema.project)
      .values({
        organizationId: orgId,
        name: d.name,
        description: d.description || null,
        draft: { zones: c.zones, markets: c.markets, backfillDays: d.backfillDays },
        createdBy: me.userId,
      })
      .returning();
    return p;
  }

  private async requireEditor(req: Request, orgId: string) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new UnauthorizedException({ message: 'Sign in first.' });
    const [m] = await db
      .select()
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, session.user.id)));
    if (!m) throw new ForbiddenException({ message: "You're not in this workspace." });
    if (m.role === 'viewer') throw new ForbiddenException({ message: 'Viewers can’t create projects.' });
    return m;
  }
}
