import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { sharedReader } from '../shares/share-read';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { cached } from '../pipeline/analytics/cache';
import { parseRange, resolveWindow } from '../pipeline/analytics/window';
import * as obs from '../pipeline/observatory';

const EMPTY = { status: 'empty' } as const;

// The Story Observatory: stories (clusters of related headlines) as measurable objects that
// emerge, grow, peak and end. Aggregates are computed on the server from the stored headlines
// and embeddings and cached while the project's headlines are unchanged. Members read.
@ApiTags('observatory')
@Controller('api/workspaces/:orgId/projects/:projectId/observatory')
export class ObservatoryController {
  /** Every story active in ?range= (24h | 3d | 7d | 14d | 30d | all, default all) as replay frames. */
  @Get()
  async landing(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId') p: string,
    @Query('range') raw?: string,
  ) {
    await this.guard(r, o, p);
    const range = parseRange(raw ?? 'all');
    if (!range)
      throw new BadRequestException({
        message: 'range must be 24h, 3d, 7d, 14d, 30d or all.',
      });
    return cached(pool, p, `observatory|${range}`, async () => {
      const w = await resolveWindow(pool, p, range);
      return w ? obs.observatory(pool, p, w) : EMPTY;
    });
  }

  /** Headlines behind a chart point: ?from= &to= (ISO), optional story, source, limit (max 40). */
  @Get('evidence')
  async evidence(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId') p: string,
    @Query() q: Record<string, string>,
  ) {
    await this.guard(r, o, p);
    const f = obs.parseEvidence(q);
    if (!f)
      throw new BadRequestException({
        message:
          'from and to must be ISO times (from before to); story must be a story id.',
      });
    return obs.evidence(pool, p, f);
  }

  /** One story as of ?asOf= (ISO, default the project's now): everything before that moment only. */
  @Get('stories/:storyId')
  async story(
    @Req() r: Request,
    @Param('orgId') o: string,
    @Param('projectId') p: string,
    @Param('storyId', new ParseUUIDPipe()) storyId: string,
    @Query('asOf') asOf?: string,
  ) {
    await this.guard(r, o, p);
    const t = asOf ? Date.parse(asOf) : NaN;
    if (asOf && isNaN(t))
      throw new BadRequestException({ message: 'asOf must be an ISO time.' });
    const w = await resolveWindow(pool, p, 'all');
    if (!w) throw new NotFoundException({ message: 'Story not found.' });
    const now = w.to.getTime();
    // round to the minute so a scrubbed position reuses the cache
    const at = Math.min(isNaN(t) ? now : Math.floor(t / 60_000) * 60_000, now);
    const res = await cached(
      pool,
      p,
      `observatory:story|${storyId}|${at}`,
      () => obs.storyProfile(pool, p, storyId, at, now),
    );
    if (!res) throw new NotFoundException({ message: 'Story not found.' });
    return res;
  }

  private async guard(req: Request, orgId: string, projectId: string) {
    if (sharedReader(req, orgId)) return;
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
    const [proj] = await db
      .select({ id: schema.project.id })
      .from(schema.project)
      .where(
        and(
          eq(schema.project.id, projectId),
          eq(schema.project.organizationId, orgId),
        ),
      );
    if (!proj) throw new NotFoundException({ message: 'Project not found.' });
  }
}
