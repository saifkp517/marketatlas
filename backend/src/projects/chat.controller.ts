import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { AgentChatService, ChatNotFound } from '../agent/agent-chat.service';
import { SessionBusy } from '../agent/steward';
import { auth } from '../auth/auth';
import { db, schema } from '../db/client';
import { reportsEnabled } from '../pipeline/agent/report';

/** Longest message a user can send in one turn. */
export const CHAT_CONFIG = { maxMessage: 4000 };

export class ChatMessageBody {
  message!: string;
}

// Conversations with the agent (src/agent): the steward answers each message, and research it
// hands off runs as background jobs. Sessions belong to the user who created them, inside one
// project. Messages need the claude CLI (SUMMARIES=claude-cli, like /research); reading sessions
// and jobs and cancelling a job work everywhere. There is no stream yet: a client that wants to
// know a job finished polls GET jobs.
@ApiTags('chat')
@Controller('api/workspaces/:orgId/projects/:projectId/chat')
export class ChatController {
  constructor(private readonly chat: AgentChatService) {}

  @Post('sessions')
  async newSession(@Req() req: Request, @Param('orgId') orgId: string, @Param('projectId') projectId: string) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.chat.newSession(projectId, me.userId);
  }

  /** The user's own sessions in this project, newest activity first. */
  @Get('sessions')
  async sessions(@Req() req: Request, @Param('orgId') orgId: string, @Param('projectId') projectId: string) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.chat.listSessions(projectId, me.userId);
  }

  /** The session with its messages and its research jobs (without their reports). */
  @Get('sessions/:sessionId')
  async session(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return this.guard(() => this.chat.detail(projectId, me.userId, sessionId));
  }

  /** One turn: the reply, its sources and citation check, what the tools did, and the cost. Slow. */
  @Post('sessions/:sessionId/messages')
  @HttpCode(200)
  async send(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('sessionId', new ParseUUIDPipe()) sessionId: string,
    @Body() body: ChatMessageBody,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const message = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message || message.length > CHAT_CONFIG.maxMessage)
      throw new BadRequestException({
        message: `message is required (at most ${CHAT_CONFIG.maxMessage} characters).`,
      });
    if (!reportsEnabled())
      throw new ServiceUnavailableException({
        message: 'Chat is off on this server (SUMMARIES=claude-cli).',
      });
    return this.guard(async () => {
      try {
        return await this.chat.send(projectId, me.userId, sessionId, message);
      } catch (e) {
        if (e instanceof SessionBusy) throw new ConflictException({ message: e.message });
        if (e instanceof ChatNotFound) throw e;
        throw new BadGatewayException({
          message: `The answer could not be written: ${(e as Error).message}`,
        });
      }
    });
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
    return this.guard(() => this.chat.jobs(projectId, me.userId, sessionId));
  }

  /** One research job with its report. */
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
    return this.guard(() => this.chat.job(projectId, me.userId, sessionId, jobId));
  }

  /** Stops a queued or running job. `cancelled` is false when it had already ended. */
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
    return this.guard(() => this.chat.cancel(projectId, me.userId, sessionId, jobId));
  }

  /** A session or job that is missing, in another project or someone else's is a 404. */
  private async guard<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ChatNotFound) throw new NotFoundException({ message: e.message });
      throw e;
    }
  }

  private async requireProject(orgId: string, projectId: string) {
    const [p] = await db
      .select()
      .from(schema.project)
      .where(and(eq(schema.project.id, projectId), eq(schema.project.organizationId, orgId)));
    if (!p) throw new NotFoundException({ message: 'Project not found.' });
    return p;
  }

  private async requireMember(req: Request, orgId: string) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) throw new UnauthorizedException({ message: 'Sign in first.' });
    const [m] = await db
      .select()
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, session.user.id)));
    if (!m) throw new ForbiddenException({ message: "You're not in this workspace." });
    return m;
  }
}
