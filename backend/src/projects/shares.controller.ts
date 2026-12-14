import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  GoneException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { getJob, getSession, listJobs, loadMessages } from '../agent/sessions';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { cached } from '../pipeline/analytics/cache';
import {
  buildWindow,
  parseRange,
  resolveWindow,
  type Range,
} from '../pipeline/analytics/window';
import * as obs from '../pipeline/observatory';
import {
  access,
  clampEvidence,
  createShare,
  getShare,
  isTarget,
  isVisibility,
  listShares,
  revoke,
  setVisibility,
  shareByToken,
  type Share,
} from '../shares/shares';

const EMPTY = { status: 'empty' } as const;

async function viewerOf(req: Request) {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  return session?.user ?? null;
}

async function memberOf(userId: string, orgId: string) {
  const [m] = await db
    .select()
    .from(schema.member)
    .where(
      and(
        eq(schema.member.organizationId, orgId),
        eq(schema.member.userId, userId),
      ),
    );
  return m ?? null;
}

/** The project's workspace and now (its last headline, or real time while live). */
async function projectOf(projectId: string) {
  const [p] = await db
    .select({
      id: schema.project.id,
      name: schema.project.name,
      orgId: schema.project.organizationId,
    })
    .from(schema.project)
    .where(eq(schema.project.id, projectId));
  return p ?? null;
}

/** The observatory window for `range` ending at `at` (never after the project's now). */
async function windowAt(projectId: string, range: Range, at: number) {
  const w = await resolveWindow(pool, projectId, 'all');
  if (!w) return null;
  return buildWindow(range, w.first, new Date(Math.min(at, w.to.getTime())));
}

const publicShare = (s: Share) => ({
  id: s.id,
  token: s.token,
  targetType: s.targetType,
  targetId: s.targetId,
  params: s.params,
  visibility: s.visibility,
  createdAt: s.createdAt,
  revokedAt: s.revokedAt,
});

export class CreateShareBody {
  targetType!: string;
  targetId?: string | null;
  params?: Record<string, unknown>;
  visibility?: string;
}

// Members manage the links to a project's views: create one (its parameters are frozen here),
// list them, switch private/public, revoke. Viewers can list but not change.
@ApiTags('shares')
@Controller('api/workspaces/:orgId/projects/:projectId/shares')
export class ProjectSharesController {
  @Get()
  async list(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId', new ParseUUIDPipe()) p: string,
    @Query('targetType') targetType?: string,
    @Query('targetId') targetId?: string,
  ) {
    await this.guard(r, o, p);
    return (
      await listShares(
        pool,
        p,
        isTarget(targetType) ? targetType : undefined,
        targetId || undefined,
      )
    ).map(publicShare);
  }

  @Post()
  async create(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId', new ParseUUIDPipe()) p: string,
    @Body() b: CreateShareBody,
  ) {
    const me = await this.guard(r, o, p, true);
    if (!isTarget(b?.targetType))
      throw new BadRequestException({
        message:
          'targetType must be observatory, story, chat, report or project.',
      });
    const visibility = b.visibility ?? 'private';
    if (!isVisibility(visibility))
      throw new BadRequestException({
        message: 'visibility must be private or public.',
      });
    const w = await resolveWindow(pool, p, 'all');
    const now = w ? w.to.getTime() : Date.now();
    const at = (raw: unknown) => {
      const t = typeof raw === 'string' ? Date.parse(raw) : NaN;
      return new Date(isNaN(t) ? now : Math.min(t, now)).toISOString();
    };
    const params = b.params ?? {};
    let targetId: string | null = null;
    let frozen: Record<string, unknown>;
    if (b.targetType === 'project') {
      // live: nothing to freeze
      frozen = {};
    } else if (b.targetType === 'observatory') {
      const range = parseRange(params.range ?? 'all');
      if (!range)
        throw new BadRequestException({
          message: 'range must be 24h, 3d, 7d, 14d, 30d or all.',
        });
      frozen = { range, at: at(params.at) };
    } else if (b.targetType === 'story') {
      targetId = String(b.targetId ?? '');
      const { rows } = await pool.query(
        `SELECT 1 FROM stories WHERE id::text = $1 AND project_id = $2`,
        [targetId, p],
      );
      if (!rows.length)
        throw new NotFoundException({ message: 'Story not found.' });
      frozen = { asOf: at(params.asOf) };
    } else if (b.targetType === 'chat') {
      targetId = String(b.targetId ?? '');
      const s = await this.ownSession(targetId, o, me.userId);
      const msgs = await loadMessages(pool, s.id);
      if (!msgs.length)
        throw new BadRequestException({
          message: 'This conversation has no messages yet.',
        });
      frozen = {
        uptoSeq: msgs[msgs.length - 1].seq,
        at: new Date().toISOString(),
      };
    } else {
      targetId = String(b.targetId ?? '');
      const job = /^[0-9a-f-]{36}$/i.test(targetId)
        ? await getJob(pool, targetId)
        : null;
      if (!job) throw new NotFoundException({ message: 'Report not found.' });
      await this.ownSession(job.sessionId, o, me.userId);
      if (job.status !== 'done' || !job.text)
        throw new BadRequestException({
          message: 'Only a finished report can be shared.',
        });
      frozen = { sessionId: job.sessionId };
    }
    return publicShare(
      await createShare(pool, {
        projectId: p,
        targetType: b.targetType,
        targetId,
        params: frozen,
        visibility,
        createdBy: me.userId,
      }),
    );
  }

  @Patch(':shareId')
  async update(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId', new ParseUUIDPipe()) p: string,
    @Param('shareId', new ParseUUIDPipe()) id: string,
    @Body() b: { visibility?: string },
  ) {
    await this.guard(r, o, p, true);
    if (!isVisibility(b?.visibility))
      throw new BadRequestException({
        message: 'visibility must be private or public.',
      });
    await this.mine(id, p);
    const s = await setVisibility(pool, id, b.visibility);
    if (!s) throw new GoneException({ message: 'This link was revoked.' });
    return publicShare(s);
  }

  @Post(':shareId/revoke')
  @HttpCode(200)
  async revoke(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId', new ParseUUIDPipe()) p: string,
    @Param('shareId', new ParseUUIDPipe()) id: string,
  ) {
    await this.guard(r, o, p, true);
    await this.mine(id, p);
    return publicShare((await revoke(pool, id))!);
  }

  private async mine(id: string, projectId: string) {
    const s = await getShare(pool, id);
    if (!s || s.projectId !== projectId)
      throw new NotFoundException({ message: 'Link not found.' });
    return s;
  }

  /** Conversations are personal: only their owner shares them. */
  /** The user's own chat session in this workspace (sessions are workspace-wide and can switch
   * projects, so the share's project need not be the session's current one). */
  private async ownSession(id: string, orgId: string, userId: string) {
    const s = /^[0-9a-f-]{36}$/i.test(id) ? await getSession(pool, id) : null;
    if (!s || s.organizationId !== orgId || s.createdBy !== userId)
      throw new NotFoundException({ message: 'Conversation not found.' });
    return s;
  }

  private async guard(
    req: Request,
    orgId: string,
    projectId: string,
    edit = false,
  ) {
    const user = await viewerOf(req);
    if (!user) throw new UnauthorizedException({ message: 'Sign in first.' });
    const m = await memberOf(user.id, orgId);
    if (!m)
      throw new ForbiddenException({
        message: "You're not in this workspace.",
      });
    if (edit && m.role === 'viewer')
      throw new ForbiddenException({
        message: 'Viewers can’t create or change links.',
      });
    const proj = await projectOf(projectId);
    if (!proj || proj.orgId !== orgId)
      throw new NotFoundException({ message: 'Project not found.' });
    return m;
  }
}

// The read-only side of a link: no workspace in the path, the token says what may be read. Each
// route serves only the shared item, cut at its frozen moment; nothing here writes.
@ApiTags('shares')
@Controller('api/shares/:token')
export class SharesController {
  @Get()
  async meta(@Req() r: Request, @Param('token') token: string) {
    const { s, project } = await this.open(r, token);
    return {
      ...publicShare(s),
      token: undefined,
      project: { name: project.name },
    };
  }

  @Get('observatory')
  async observatory(@Req() r: Request, @Param('token') token: string) {
    const { s } = await this.open(r, token, ['observatory']);
    const range = parseRange(s.params.range) ?? 'all';
    const at = Date.parse(String(s.params.at));
    return cached(pool, s.projectId, `observatory|${range}|${at}`, async () => {
      const w = await windowAt(s.projectId, range, at);
      return w ? obs.observatory(pool, s.projectId, w) : EMPTY;
    });
  }

  @Get('observatory/evidence')
  async evidence(
    @Req() r: Request,
    @Param('token') token: string,
    @Query() q: Record<string, string>,
  ) {
    const { s } = await this.open(r, token, ['observatory', 'story']);
    const f = obs.parseEvidence(q);
    if (!f)
      throw new BadRequestException({
        message:
          'from and to must be ISO times (from before to); story must be a story id.',
      });
    let window: { from: number } | undefined;
    if (s.targetType === 'observatory') {
      const w = await windowAt(
        s.projectId,
        parseRange(s.params.range) ?? 'all',
        Date.parse(String(s.params.at)),
      );
      // the landing also keeps stories that were active when the range began (72h before it)
      if (w) window = { from: w.from.getTime() - 72 * 3_600_000 };
    }
    const span = clampEvidence(s, f, window);
    if (!span)
      throw new ForbiddenException({
        message: 'Outside what this link shares.',
      });
    return obs.evidence(pool, s.projectId, { ...f, ...span });
  }

  @Get('observatory/stories/:storyId')
  async story(
    @Req() r: Request,
    @Param('token') token: string,
    @Param('storyId', new ParseUUIDPipe()) storyId: string,
  ) {
    const { s } = await this.open(r, token, ['story']);
    if (storyId !== s.targetId)
      throw new ForbiddenException({
        message: 'Outside what this link shares.',
      });
    const w = await resolveWindow(pool, s.projectId, 'all');
    if (!w) throw new NotFoundException({ message: 'Story not found.' });
    const now = w.to.getTime();
    const at = Math.min(
      Math.floor(Date.parse(String(s.params.asOf)) / 60_000) * 60_000,
      now,
    );
    const res = await cached(
      pool,
      s.projectId,
      `observatory:story|${storyId}|${at}`,
      () => obs.storyProfile(pool, s.projectId, storyId, at, now),
    );
    if (!res) throw new NotFoundException({ message: 'Story not found.' });
    return res;
  }

  /** The conversation up to the message it was shared at, with the jobs started by then. */
  @Get('chat')
  async chat(@Req() r: Request, @Param('token') token: string) {
    const { s } = await this.open(r, token, ['chat']);
    const session = await getSession(pool, s.targetId!);
    if (!session)
      throw new NotFoundException({ message: 'Conversation not found.' });
    const upto = Number(s.params.uptoSeq);
    const at = Date.parse(String(s.params.at));
    const messages = (await loadMessages(pool, session.id, 1000)).filter(
      (m) => m.seq <= upto,
    );
    const jobs = (await listJobs(pool, session.id))
      .filter((j) => Date.parse(j.createdAt) <= at)
      .map((j) => ({
        id: j.id,
        kind: j.kind,
        question: j.question,
        // a job still running when the link was made shows as it was then
        status:
          j.finishedAt && Date.parse(j.finishedAt) <= at ? j.status : 'running',
        model: j.model,
        costUsd:
          j.finishedAt && Date.parse(j.finishedAt) <= at ? j.costUsd : null,
        error: j.finishedAt && Date.parse(j.finishedAt) <= at ? j.error : null,
        createdAt: j.createdAt,
        startedAt: j.startedAt,
        finishedAt:
          j.finishedAt && Date.parse(j.finishedAt) <= at ? j.finishedAt : null,
        deliveredAt: null,
      }));
    return {
      session: {
        id: session.id,
        title: session.title,
        createdAt: session.createdAt,
      },
      messages,
      jobs,
    };
  }

  /** A report: the shared one, or one finished in the shared conversation by its moment. */
  @Get('report')
  async report(
    @Req() r: Request,
    @Param('token') token: string,
    @Query('job') jobId?: string,
  ) {
    const { s } = await this.open(r, token, ['report', 'chat']);
    const id = s.targetType === 'report' ? s.targetId! : String(jobId ?? '');
    const job = /^[0-9a-f-]{36}$/i.test(id) ? await getJob(pool, id) : null;
    const sessionId =
      s.targetType === 'report' ? String(s.params.sessionId) : s.targetId;
    const at =
      s.targetType === 'chat' ? Date.parse(String(s.params.at)) : Infinity;
    if (
      !job ||
      job.sessionId !== sessionId ||
      job.status !== 'done' ||
      !job.finishedAt ||
      Date.parse(job.finishedAt) > at
    )
      throw new NotFoundException({ message: 'Report not found.' });
    return {
      id: job.id,
      kind: job.kind,
      question: job.question,
      status: job.status,
      model: job.model,
      costUsd: job.costUsd,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      text: job.text,
      sources: job.sources,
      check: job.check,
    };
  }

  private async open(
    req: Request,
    token: string,
    types?: Share['targetType'][],
  ) {
    const s = await shareByToken(pool, token);
    if (!s)
      throw new NotFoundException({ message: 'This link does not exist.' });
    const project = await projectOf(s.projectId);
    if (!project?.orgId)
      throw new NotFoundException({ message: 'This link does not exist.' });
    const orgId = project.orgId;
    const user =
      s.visibility === 'private' && !s.revokedAt ? await viewerOf(req) : null;
    const verdict = access(s, {
      signedIn: !!user,
      member: user ? !!(await memberOf(user.id, orgId)) : false,
    });
    if (verdict === 'revoked')
      throw new GoneException({ message: 'This link was revoked.' });
    if (verdict === 'sign-in')
      throw new UnauthorizedException({
        message:
          'This link is private: sign in with an account in its workspace.',
      });
    if (verdict === 'forbidden')
      throw new ForbiddenException({
        message: 'This link is private to members of its workspace.',
      });
    if (types && !types.includes(s.targetType))
      throw new NotFoundException({ message: 'Not part of this link.' });
    return { s, project };
  }
}
