import {
  BadGatewayException,
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, desc, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { ask, ASK_CONFIG } from '../pipeline/agent/ask';
import { reportsEnabled } from '../pipeline/agent/report';
import { research } from '../research/researcher';
import {
  DomainError,
  draftDomain as draftDomainSuggestion,
  getDomain,
  saveDomain,
  validateDomain,
} from '../pipeline/labels/domain';
import { alertDays, dayRange } from '../pipeline/bursts/alert-days';
import { DAY_RE, rankedStories } from '../pipeline/stories/ranked';
import { storyHistory } from '../pipeline/stories/story-history';
import { incidentsCsv } from '../pipeline/storylines/csv';
import { storylineHistory } from '../pipeline/storylines/history';
import {
  listStorylines,
  storylineDetail,
  storylinePlaces,
} from '../pipeline/storylines/views';

export class DomainBody {
  /** Short name, e.g. geopolitics, tech. */
  domain!: string;
  incidentDef!: string;
  commentaryDef!: string;
}

export class AskBody {
  question!: string;
}

export class ResearchBody {
  question!: string;
}

// What the intelligence layer exposes per project: the domain definition, the
// incident CSV, the daily brief and agent answers. Same auth as the projects controller:
// members read, everyone but viewers changes.
@ApiTags('intelligence')
@Controller('api/workspaces/:orgId/projects/:projectId')
export class IntelController {
  /** The current domain definition (and how many labels predate it), or null. */
  @Get('domain')
  async getDomain(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return getDomain(pool, projectId);
  }

  /**
   * Saves a new domain version. Headlines labeled under an older version keep their labels (see
   * pipeline/labels/domain.ts); new ones are labeled under this one.
   */
  @Put('domain')
  async putDomain(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: DomainBody,
  ) {
    const me = await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId);
    try {
      return await saveDomain(pool, projectId, validateDomain(body), me.userId);
    } catch (e) {
      if (e instanceof DomainError)
        throw new BadRequestException({ message: e.message });
      if ((e as { code?: string }).code === '23505')
        throw new ConflictException({
          message: 'The domain was changed at the same time. Try again.',
        });
      throw e;
    }
  }

  /** Haiku's suggestion for the domain definition, from the project's name, description and
   *  config. Not saved: send it (edited or not) with PUT domain. */
  @Post('domain/draft')
  @HttpCode(200)
  async draftDomain(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId);
    try {
      return await draftDomainSuggestion(pool, projectId);
    } catch (e) {
      throw new BadRequestException({
        message: `Draft failed: ${(e as Error).message}`,
      });
    }
  }

  /** One row per incident story. */
  @Get('incidents.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="incidents.csv"')
  async incidentsCsv(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return incidentsCsv(pool, projectId);
  }

  /** The newest brief (of ?day=YYYY-MM-DD if given), or null. */
  @Get('brief')
  async brief(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('day') day?: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day))
      throw new BadRequestException({ message: 'day must be YYYY-MM-DD.' });
    const b = schema.brief;
    const [row] = await db
      .select()
      .from(b)
      .where(and(eq(b.projectId, projectId), day ? eq(b.day, day) : undefined))
      .orderBy(desc(b.day), desc(b.createdAt))
      .limit(1);
    return row ?? null;
  }

  /** Live storylines with incidents, most active first. */
  @Get('storylines')
  async storylines(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return listStorylines(pool, projectId);
  }

  /** Where the live storylines happen: cities and landmarks their headlines name. */
  @Get('places')
  async places(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return storylinePlaces(pool, projectId);
  }

  /** One storyline: daily rows, summary, and its stories with their labeled headlines. */
  @Get('storylines/:storylineId')
  async storyline(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('storylineId', new ParseUUIDPipe()) storylineId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const line = await storylineDetail(pool, projectId, storylineId);
    if (!line) throw new NotFoundException({ message: 'Storyline not found.' });
    return line;
  }

  /** How one storyline grew: a row per saved day with what changed, its summary and its alerts. */
  @Get('storylines/:storylineId/history')
  async storylineHistory(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('storylineId', new ParseUUIDPipe()) storylineId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const h = await storylineHistory(pool, projectId, storylineId);
    if (!h) throw new NotFoundException({ message: 'Storyline not found.' });
    return h;
  }

  /** What alerting did per day: ?day=YYYY-MM-DD, or ?from= and ?to=, else the newest days. */
  @Get('alerts')
  async alerts(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('day') day?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const range = dayRange({ day, from, to });
    if (!range)
      throw new BadRequestException({
        message: 'day, from and to must be YYYY-MM-DD, and from before to.',
      });
    return alertDays(pool, projectId, range);
  }

  /**
   * Stories ranked on a day with the sampler's score: ?asOf=YYYY-MM-DD (default: the latest day),
   * ?limit= (default 50, at most 500), ?incidents=1 to keep only incident stories. Past days are
   * rebuilt from today's clusters, not saved snapshots.
   */
  @Get('stories/ranked')
  async rankedStories(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('asOf') asOf?: string,
    @Query('limit') limit?: string,
    @Query('incidents') incidents?: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    if (asOf && (!DAY_RE.test(asOf) || isNaN(Date.parse(asOf))))
      throw new BadRequestException({ message: 'asOf must be YYYY-MM-DD.' });
    const n = limit === undefined ? 50 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 500)
      throw new BadRequestException({
        message: 'limit must be a whole number from 1 to 500.',
      });
    return rankedStories(pool, projectId, {
      asOf,
      limit: n,
      incidentsOnly: incidents === '1' || incidents === 'true',
    });
  }

  /** How one story changed, day by day, from its first headline to the last day. */
  @Get('stories/:storyId/history')
  async storyHistory(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('storyId', new ParseUUIDPipe()) storyId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const h = await storyHistory(pool, projectId, storyId);
    if (!h) throw new NotFoundException({ message: 'Story not found.' });
    return h;
  }

  /**
   * Free-form research over the project's saved news: the model calls read-only tools and
   * answers with [n] citations to headline URLs (research/researcher.ts). Slow: tens of seconds.
   */
  @Post('research')
  @HttpCode(200)
  async research(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: ResearchBody,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const q = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!q || q.length > ASK_CONFIG.maxQuestion)
      throw new BadRequestException({
        message: `question is required (at most ${ASK_CONFIG.maxQuestion} characters).`,
      });
    if (!reportsEnabled())
      throw new ServiceUnavailableException({
        message: 'Research is off on this server (SUMMARIES=claude-cli).',
      });
    try {
      return await research({ pool, projectId }, q);
    } catch (e) {
      throw new BadGatewayException({
        message: `The research could not be completed: ${(e as Error).message}`,
      });
    }
  }

  /** "What is new in <storyline> since <day>?" Answered from saved daily rows. */
  @Post('ask')
  @HttpCode(200)
  async ask(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: AskBody,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const q = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!q || q.length > ASK_CONFIG.maxQuestion)
      throw new BadRequestException({
        message: `question is required (at most ${ASK_CONFIG.maxQuestion} characters).`,
      });
    if (!reportsEnabled())
      throw new ServiceUnavailableException({
        message: 'Answers are off on this server (SUMMARIES=claude-cli).',
      });
    try {
      return await ask(pool, projectId, q, { userId: me.userId });
    } catch (e) {
      throw new BadGatewayException({
        message: `The answer could not be written: ${(e as Error).message}`,
      });
    }
  }

  private async requireProject(orgId: string, projectId: string) {
    const [p] = await db
      .select()
      .from(schema.project)
      .where(
        and(
          eq(schema.project.id, projectId),
          eq(schema.project.organizationId, orgId),
        ),
      );
    if (!p) throw new NotFoundException({ message: 'Project not found.' });
    return p;
  }

  private async requireEditor(req: Request, orgId: string) {
    const m = await this.requireMember(req, orgId);
    if (m.role === 'viewer')
      throw new ForbiddenException({
        message: 'Viewers can’t change projects.',
      });
    return m;
  }

  private async requireMember(req: Request, orgId: string) {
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
