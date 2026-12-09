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
import { sharedReader } from '../shares/share-read';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { reportsEnabled } from '../pipeline/agent/report';
import { research } from '../research/researcher';
import { createReport, getReport, listReports } from '../reports/build';
import { logAgentTurn } from '../llm/agent-log';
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
import { incidentsCsv } from '../pipeline/incidents/csv';
import { storyPlaces } from '../pipeline/stories/places';
import { backfillProgress } from '../pipeline/overview/backfill';
import {
  projectOverview,
  projectSummary,
} from '../pipeline/overview/overview';

export class DomainBody {
  /** Short name, e.g. geopolitics, tech. */
  domain!: string;
  incidentDef!: string;
  commentaryDef!: string;
}

export class ResearchBody {
  question!: string;
  /** Earlier turns of the chat, oldest first: context for follow-ups. */
  history?: { question: string; answer: string }[];
}

const MAX_QUESTION = 500;

// What the intelligence layer exposes per project: the domain definition, the
// incident CSV, the daily brief, alerts, ranked stories and research. Same auth as the projects controller:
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

  /** Where the top stories happen: cities and landmarks their headlines name. */
  @Get('places')
  async places(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return storyPlaces(pool, projectId);
  }

  /**
   * The Overview tab: metrics, the stories alive now, how stories live and the daily news
   * waves, all computed from this project's own articles, stories, rankings and alerts.
   */
  @Get('overview')
  async overview(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return projectOverview(pool, projectId);
  }

  /** Dates, stories and outlets of the project: the header's one-line subtitle. */
  @Get('overview/summary')
  async overviewSummary(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return projectSummary(pool, projectId);
  }

  /** Backfill progress per day, read from ingest_log: cells, files done, time left at the current pace. */
  @Get('overview/backfill')
  async overviewBackfill(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return backfillProgress(pool, projectId, {
      incoming: true,
    });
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
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const q = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!q || q.length > MAX_QUESTION)
      throw new BadRequestException({
        message: `question is required (at most ${MAX_QUESTION} characters).`,
      });
    if (!reportsEnabled())
      throw new ServiceUnavailableException({
        message: 'Research is off on this server (SUMMARIES=claude-cli).',
      });
    const t0 = Date.now();
    const history = Array.isArray(body.history)
        ? body.history
            .filter(
              (h) =>
                typeof h?.question === 'string' &&
                typeof h?.answer === 'string',
            )
            .slice(-4)
            .map((h) => ({
              question: h.question.slice(0, MAX_QUESTION),
              answer: h.answer.slice(0, 4000),
            }))
        : [];
    try {
      const r = await research({ pool, projectId }, q, { history });
      void logAgentTurn({
        agent: 'research',
        userId: me.userId,
        organizationId: orgId,
        projectId,
        input: q,
        output: r.answer,
        history,
        trace: r.trace,
        extra: { gaps: r.gaps, sources: r.sources, seen: r.seen, answered: r.answered },
        model: r.model,
        modelCalls: r.modelCalls,
        usage: r.usage,
        durationMs: Date.now() - t0,
      });
      return r;
    } catch (e) {
      void logAgentTurn({
        agent: 'research',
        userId: me.userId,
        organizationId: orgId,
        projectId,
        input: q,
        durationMs: Date.now() - t0,
        error: (e as Error).message,
      });
      throw new BadGatewayException({
        message: `The research could not be completed: ${(e as Error).message}`,
      });
    }
  }

  /** Stored reports, newest first (no payload). */
  @Get('reports')
  async reports(@Req() req: Request, @Param('orgId') orgId: string, @Param('projectId') projectId: string) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return listReports(pool, projectId);
  }

  @Get('reports/:id')
  async report(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const r = await getReport(pool, projectId, id);
    if (!r) throw new NotFoundException({ message: 'Report not found.' });
    return r;
  }

  /** A custom report over [from, to) (ISO times). */
  @Post('reports')
  async newReport(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: { from?: string; to?: string },
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId);
    const f = Date.parse(String(body?.from));
    const t = Date.parse(String(body?.to));
    if (isNaN(f) || isNaN(t) || f >= t) throw new BadRequestException({ message: 'Give from and to as dates, from before to.' });
    try {
      return await createReport(pool, projectId, 'custom', { from: new Date(f).toISOString(), to: new Date(t).toISOString() });
    } catch (e) {
      throw new BadRequestException({ message: (e as Error).message });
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
    const shared = sharedReader(req, orgId);
    if (shared) return shared;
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
