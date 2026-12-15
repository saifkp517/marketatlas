import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { SearchEvent } from '../llm/claude-agent';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { AgentChatService, ChatNotFound } from '../agent/agent-chat.service';
import { SessionBusy } from '../agent/steward';
import type { ChartSpec } from '../agent/capabilities';
import { auth } from '../auth/auth';
import { db, schema } from '../db/client';
import { MAX_K } from '../storage/search';
import { visibleTo } from './visibility';

/** Longest message a user can send in one turn. */
export const CHAT_CONFIG = { maxMessage: 4000 };

export class ChatMessageBody {
  message!: string;
}

export class RerunBody {
  /** Headlines to return, 1 to MAX_K. */
  limit!: number;
}

export class NewSessionBody {
  /** The project the session starts on; none when absent. */
  projectId?: string;
}

/** Auth, ownership and error mapping shared by the workspace routes and the project ones. */
abstract class ChatRoutes {
  constructor(protected readonly chat: AgentChatService) {}

  /**
   * One turn as JSON, or with ?stream=1 as NDJSON lines: {"type":"text","delta"} while the reply
   * is written, {"type":"search","query"} / {"type":"search","links"} during a web search, {"type":"chart","chart"} when a chart tool returns ({"type":"reset"} when the model starts a new message), then {"type":"done","turn"}
   * or {"type":"error","message"}. Errors before the first line are plain HTTP errors.
   */
  protected async reply(
    res: Response,
    stream: string | undefined,
    orgId: string,
    userId: string,
    sessionId: string,
    body: ChatMessageBody,
  ) {
    if (stream !== '1')
      return res.json(await this.turn(orgId, userId, sessionId, body));
    const abort = new AbortController();
    res.on('close', () => !res.writableEnded && abort.abort());
    const line = (o: object) => {
      if (!res.headersSent) {
        res
          .status(200)
          .set({
            'Content-Type': 'application/x-ndjson',
            'Cache-Control': 'no-cache',
            'X-Accel-Buffering': 'no',
          });
        res.flushHeaders();
      }
      res.write(JSON.stringify(o) + '\n');
    };
    try {
      const turn = await this.turn(orgId, userId, sessionId, body, {
        signal: abort.signal,
        onText: (delta) =>
          line(delta === null ? { type: 'reset' } : { type: 'text', delta }),
        onSearch: (e) => line({ type: 'search', ...e }),
        onChart: (chart) => line({ type: 'chart', chart }),
      });
      line({ type: 'done', turn });
    } catch (e) {
      if (!res.headersSent) throw e;
      line({
        type: 'error',
        message:
          (e as { response?: { message?: string } }).response?.message ??
          (e as Error).message,
      });
    }
    res.end();
  }

  protected async turn(
    orgId: string,
    userId: string,
    sessionId: string,
    body: ChatMessageBody,
    opts: {
      signal?: AbortSignal;
      onText?: (delta: string | null) => void;
      onSearch?: (e: SearchEvent) => void;
      onChart?: (c: ChartSpec) => void;
    } = {},
  ) {
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > CHAT_CONFIG.maxMessage)
      throw new BadRequestException({
        message: `message is required (at most ${CHAT_CONFIG.maxMessage} characters).`,
      });
    return this.guard(async () => {
      try {
        return await this.chat.send(orgId, userId, sessionId, message, opts);
      } catch (e) {
        if (e instanceof SessionBusy)
          throw new ConflictException({ message: e.message });
        if (e instanceof ChatNotFound) throw e;
        throw new BadGatewayException({
          message: `The answer could not be written: ${(e as Error).message}`,
        });
      }
    });
  }

  /** A session or job that is missing, in another workspace or someone else's is a 404. */
  protected async guard<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ChatNotFound)
        throw new NotFoundException({ message: e.message });
      throw e;
    }
  }

  protected async requireProject(orgId: string, projectId: string) {
    const [p] = await db
      .select()
      .from(schema.project)
      .where(and(eq(schema.project.id, projectId), visibleTo(orgId)));
    if (!p) throw new NotFoundException({ message: 'Project not found.' });
    return p;
  }

  protected async requireMember(req: Request, orgId: string) {
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (!session)
      throw new UnauthorizedException({ message: 'Sign in first.' });
    const [m] = await db
      .select()
      .from(schema.member)
      .where(
        and(
          eq(schema.member.organizationId, orgId),
          eq(schema.member.userId, session.user.id),
        ),
      );
    if (!m)
      throw new ForbiddenException({
        message: "You're not in this workspace.",
      });
    return m;
  }
}

// Conversations with the agent (src/agent): the steward answers each message, and research it
// hands off runs as background jobs. Sessions belong to the user who created them, inside one
// workspace, and look at one project at a time (none at first; the agent's switchProject moves
// them), so the agent can set up a first project in an empty workspace. There is no stream yet: a client that wants to know a job finished polls GET jobs.
@ApiTags('chat')
@Controller('api/workspaces/:orgId/chat')
export class WorkspaceChatController extends ChatRoutes {
  constructor(chat: AgentChatService) {
    super(chat);
  }

  /** A new session; body.projectId (optional) is the project it starts on. */
  @Post('sessions')
  async newSession(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: NewSessionBody,
  ) {
    const me = await this.requireMember(req, orgId);
    const projectId =
      typeof body?.projectId === 'string' && body.projectId
        ? body.projectId
        : null;
    if (projectId) {
      if (!/^[0-9a-f-]{36}$/i.test(projectId))
        throw new BadRequestException({ message: 'projectId must be a UUID.' });
      await this.requireProject(orgId, projectId);
    }
    return this.chat.newSession(orgId, me.userId, projectId);
  }

  /** The user's own sessions in this workspace, newest activity first. */
  @Get('sessions')
  async sessions(@Req() req: Request, @Param('orgId') orgId: string) {
    const me = await this.requireMember(req, orgId);
    return this.chat.listSessions(orgId, me.userId);
  }

  /** The session with its messages and its research jobs (without their reports). */
  @Get('sessions/:sessionId')
  async session(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.guard(() => this.chat.detail(orgId, me.userId, sessionId));
  }

  /** Deletes the chat and its messages. 409 while a message in it is being answered. */
  @Delete('sessions/:sessionId')
  @HttpCode(200)
  async remove(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.guard(async () => {
      try {
        await this.chat.remove(orgId, me.userId, sessionId);
        return { deleted: true };
      } catch (e) {
        if (e instanceof SessionBusy)
          throw new ConflictException({ message: e.message });
        throw e;
      }
    });
  }

  /** One turn: the reply, its sources and citation check, what the tools did, and the cost. Slow. */
  @Post('sessions/:sessionId/messages')
  @HttpCode(200)
  async send(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Body() body: ChatMessageBody,
    @Query('stream') stream: string | undefined,
    @Res() res: Response,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.reply(res, stream, orgId, me.userId, sessionId, body);
  }

  /** Runs a result table's search again with another number of headlines; returns the new table. */
  @Post('sessions/:sessionId/messages/:seq/tables/:index/rerun')
  @HttpCode(200)
  async rerun(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Param('seq', ParseIntPipe) seq: number,
    @Param('index', ParseIntPipe) index: number,
    @Body() body: RerunBody,
  ) {
    const me = await this.requireMember(req, orgId);
    const k = body?.limit;
    if (!Number.isInteger(k) || k < 1 || k > MAX_K)
      throw new BadRequestException({
        message: `Pick a whole number from 1 to ${MAX_K}.`,
      });
    return this.guard(async () => {
      try {
        return await this.chat.rerun(
          orgId,
          me.userId,
          sessionId,
          seq,
          index,
          k,
        );
      } catch (e) {
        if (e instanceof ChatNotFound) throw e;
        throw new BadGatewayException({
          message: `The search could not be run: ${(e as Error).message}`,
        });
      }
    });
  }

  @Get('sessions/:sessionId/jobs')
  async jobs(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.guard(() => this.chat.jobs(orgId, me.userId, sessionId));
  }

  /** One research job with its report. */
  @Get('sessions/:sessionId/jobs/:jobId')
  async job(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.guard(() => this.chat.job(orgId, me.userId, sessionId, jobId));
  }

  /** Stops a queued or running job. `cancelled` is false when it had already ended. */
  @Post('sessions/:sessionId/jobs/:jobId/cancel')
  @HttpCode(200)
  async cancel(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    return this.guard(() =>
      this.chat.cancel(orgId, me.userId, sessionId, jobId),
    );
  }
}

// The older project-scoped routes, kept as thin wrappers: a new session starts on the project,
// the list holds the sessions now looking at it, and the rest is the workspace session (which
// may have switched to another project since).
@ApiTags('chat')
@Controller('api/workspaces/:orgId/projects/:projectId/chat')
export class ChatController extends ChatRoutes {
  constructor(chat: AgentChatService) {
    super(chat);
  }

  @Post('sessions')
  async newSession(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.chat.newSession(orgId, me.userId, projectId);
  }

  /** The user's own sessions looking at this project, newest activity first. */
  @Get('sessions')
  async sessions(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.chat.listSessions(orgId, me.userId, projectId);
  }

  @Get('sessions/:sessionId')
  async session(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.guard(() => this.chat.detail(orgId, me.userId, sessionId));
  }

  @Post('sessions/:sessionId/messages')
  @HttpCode(200)
  async send(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Body() body: ChatMessageBody,
    @Query('stream') stream: string | undefined,
    @Res() res: Response,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.reply(res, stream, orgId, me.userId, sessionId, body);
  }

  @Get('sessions/:sessionId/jobs')
  async jobs(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.guard(() => this.chat.jobs(orgId, me.userId, sessionId));
  }

  @Get('sessions/:sessionId/jobs/:jobId')
  async job(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.guard(() => this.chat.job(orgId, me.userId, sessionId, jobId));
  }

  @Post('sessions/:sessionId/jobs/:jobId/cancel')
  @HttpCode(200)
  async cancel(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.guard(() =>
      this.chat.cancel(orgId, me.userId, sessionId, jobId),
    );
  }
}
