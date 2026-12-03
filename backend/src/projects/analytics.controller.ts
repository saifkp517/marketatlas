import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import * as analytics from '../pipeline/analytics';
import { cached } from '../pipeline/analytics/cache';
import { parseTypes } from '../pipeline/analytics/entities';
import {
  parseRange,
  resolveWindow,
  type Window,
} from '../pipeline/analytics/window';

/** What a chart returns when the project has no dated headline yet. */
const EMPTY = { status: 'empty' } as const;

// Aggregated views of a project's news for the Overview dashboard. Every route takes ?range=
// (24h | 3d | 7d | 14d | 30d | all, default 7d), is computed in SQL on the server and cached
// briefly; none returns raw headlines except the bounded drill-down at /analytics/headlines.
// Same auth as the intel controller: members read.
@ApiTags('analytics')
@Controller('api/workspaces/:orgId/projects/:projectId/analytics')
export class AnalyticsController {
  @Get('summary')
  summary(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'summary', (w) => analytics.summary(pool, p, w));
  }

  @Get('anomalies')
  anomalies(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'anomalies', (w) => analytics.anomalies(pool, p, w));
  }

  /** ?kind=cluster (story clusters, default) | theme (GDELT themes) */
  @Get('topics')
  topics(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string, @Query('kind') kind?: string) {
    const k = kind === 'theme' ? 'theme' : 'cluster';
    return this.run(r, o, p, range, `topics:${k}`, (w) => analytics.topics(pool, p, w, k));
  }

  @Get('events')
  events(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'events', (w) => analytics.events(pool, p, w));
  }

  /** ?types=org,person,location (default all three) */
  @Get('entities')
  entities(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string, @Query('types') types?: string) {
    const t = parseTypes(types);
    return this.run(r, o, p, range, `entities:${t.join(',')}`, (w) => analytics.entities(pool, p, w, t));
  }

  @Get('geography')
  geography(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'geography', (w) => analytics.geography(pool, p, w));
  }

  @Get('sources')
  sources(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'sources', (w) => analytics.sources(pool, p, w));
  }

  /** ?by=publisher|region &dim=type|theme|tone */
  @Get('narrative')
  narrative(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string, @Query('by') by?: string, @Query('dim') dim?: string) {
    const b = analytics.parseBy(by);
    const d = analytics.parseDim(dim);
    return this.run(r, o, p, range, `narrative:${b}:${d}`, (w) => analytics.narrative(pool, p, w, b, d));
  }

  /** ?metric=volume|incidents|topics */
  @Get('history')
  history(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string, @Query('metric') metric?: string) {
    const m = analytics.parseMetric(metric);
    return this.run(r, o, p, range, `history:${m}`, (w) => analytics.history(pool, p, w, m));
  }

  @Get('structure')
  structure(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query('range') range?: string) {
    return this.run(r, o, p, range, 'structure', (w) => analytics.structure(pool, p, w));
  }

  /** Unavailable until the workspace has market price data. */
  @Get('market')
  async market(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string) {
    await this.requireMember(r, o);
    await this.requireProject(o, p);
    return analytics.market();
  }

  /**
   * The headlines behind a chart point, at most 30: ?from= &to= (ISO, required) plus any of
   * country, eventCountry, place, entity (+ etype org|person|location), source, story, reason,
   * label (incident|commentary|unlabeled), theme, cameo, copies=1, limit.
   */
  @Get('headlines')
  async headlines(@Req() r: Request, @Param('orgId') o: string, @Param('projectId') p: string, @Query() q: Record<string, string>) {
    await this.requireMember(r, o);
    await this.requireProject(o, p);
    const f = analytics.parseDrill(q);
    if (!f)
      throw new BadRequestException({
        message: 'from and to must be ISO times (from before to), and story must be a story id.',
      });
    return analytics.headlines(pool, p, f);
  }

  private async run<T>(
    req: Request,
    orgId: string,
    projectId: string,
    rawRange: string | undefined,
    chart: string,
    compute: (w: Window) => Promise<T>,
  ): Promise<T | typeof EMPTY> {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const range = parseRange(rawRange);
    if (!range)
      throw new BadRequestException({
        message: 'range must be 24h, 3d, 7d, 14d, 30d or all.',
      });
    return cached(pool, projectId, `${chart}|${range}`, async () => {
      const w = await resolveWindow(pool, projectId, range);
      return w ? compute(w) : EMPTY;
    });
  }

  private async requireProject(orgId: string, projectId: string) {
    const [p] = await db
      .select({ id: schema.project.id })
      .from(schema.project)
      .where(
        and(
          eq(schema.project.id, projectId),
          eq(schema.project.organizationId, orgId),
        ),
      );
    if (!p) throw new NotFoundException({ message: 'Project not found.' });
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
