import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  max,
  sql,
} from 'drizzle-orm';
import type { Request } from 'express';
import { sharedReader } from '../shares/share-read';
import { assertEditable, isSupplyChain, visibleTo } from './visibility';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { FetchService, filesFor } from '../pipeline/fetch/fetch.service';
import { StoriesService } from '../pipeline/stories/stories.service';
import {
  checkDays,
  draftDomainLater,
  ProjectsService,
  validateConfig,
} from './projects.service';

export class ConfigBody {
  /** Same shape as zones.yaml: { zone_groups, zones, prefilter_country_codes, ... } */
  zones!: Record<string, unknown>;
  /** Same shape as markets.yaml: { buckets: { ... } } */
  markets!: Record<string, unknown>;
  /** Set = metadata project: { themes: { include, exclude }, locations, entities }. See
   * pipeline/metadata/filter.ts. zones and markets may then be left out. */
  metadata?: Record<string, unknown> | null;
}

export class CreateProjectBody extends ConfigBody {
  name!: string;
  description?: string;
  /** Days of GDELT history to fill in, 1-30. Default 7. */
  backfillDays?: number;
}

export class DraftBody {
  name!: string;
  description?: string;
}

export class DraftSaveBody {
  name?: string;
  description?: string;
  /** Whatever the editor has so far. Not validated until launch. */
  draft?: {
    zones?: Record<string, unknown>;
    markets?: Record<string, unknown>;
    backfillDays?: number;
  } & Record<string, unknown>;
}

export class ProjectSettingsBody {
  /** Days of GDELT history to keep filled, 1-30. */
  backfillDays?: number;
}

// Projects and their config. Every project needs its own config: no defaults.
// Saving a config starts that project's GDELT backfill right away.
@ApiTags('projects')
@Controller('api/workspaces/:orgId/projects')
export class ProjectsController {
  constructor(
    private readonly fetcher: FetchService,
    private readonly stories: StoriesService,
    private readonly projects: ProjectsService,
  ) {}

  /** Projects with a status for the sidebar dot: draft | paused | backfilling | running, and a
   * kind: 'supply_chain' for org-less projects, shared with every workspace (own sidebar section). */
  @Get()
  async list(@Req() req: Request, @Param('orgId') orgId: string) {
    await this.requireMember(req, orgId);
    const projects = await db
      .select()
      .from(schema.project)
      .where(
        and(visibleTo(orgId), isNull(schema.project.archivedAt)),
      )
      .orderBy(desc(schema.project.createdAt));
    const live = projects.filter((p) => p.launchedAt);
    const maxDays = Math.max(0, ...live.map((p) => p.backfillDays));
    const l = schema.ingestLog;
    const rows = live.length
      ? await db
          .select({ id: l.projectId, t: l.fileTime })
          .from(l)
          .where(
            and(
              inArray(
                l.projectId,
                live.map((p) => p.id),
              ),
              inArray(l.status, ['ok', 'missing', 'error']),
              gte(
                l.fileTime,
                new Date(Date.now() - (maxDays * 24 + 1) * 3600e3),
              ),
            ),
          )
      : [];
    return projects.map((p) => {
      const kind = isSupplyChain(p) ? 'supply_chain' : 'news';
      let status: 'draft' | 'paused' | 'backfilling' | 'running' = 'running';
      let progress = 1;
      if (!p.launchedAt) status = 'draft';
      else {
        const since = Date.now() - p.backfillDays * 24 * 3600e3;
        const done = rows.filter(
          (r) => r.id === p.id && r.t.getTime() >= since,
        ).length;
        progress = Math.min(1, done / filesFor(p.backfillDays));
        if (p.fetchPaused) status = 'paused';
        // A couple of files of slack: the newest 15-min file is always "missing" for a moment.
        else if (done < filesFor(p.backfillDays) - 2) status = 'backfilling';
      }
      return { ...p, kind, status, progress };
    });
  }

  /** Start a draft: just a name. The editor autosaves into it; nothing is fetched. */
  @Post('drafts')
  async createDraft(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: DraftBody,
  ) {
    const me = await this.requireEditor(req, orgId);
    if (!body.name?.trim())
      throw new BadRequestException({ message: 'name is required.' });
    const [p] = await db
      .insert(schema.project)
      .values({
        organizationId: orgId,
        name: body.name.trim(),
        description: body.description ?? null,
        draft: {},
        createdBy: me.userId,
      })
      .returning();
    return p;
  }

  @Get(':projectId')
  async get(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    return this.requireProject(orgId, projectId);
  }

  /** Autosave a draft. Accepts half-finished config. */
  @Put(':projectId/draft')
  async saveDraft(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: DraftSaveBody,
  ) {
    await this.requireEditor(req, orgId);
    const p = await this.requireProject(orgId, projectId, true);
    if (p.launchedAt)
      throw new BadRequestException({
        message: 'Project is already launched.',
      });
    const [out] = await db
      .update(schema.project)
      .set({
        ...(body.name?.trim() ? { name: body.name.trim() } : {}),
        ...(body.description !== undefined
          ? { description: body.description }
          : {}),
        ...(body.draft !== undefined ? { draft: body.draft } : {}),
      })
      .where(eq(schema.project.id, projectId))
      .returning();
    return out;
  }

  /** Validate the draft, save it as config v1, and start the backfill. */
  @Post(':projectId/launch')
  @HttpCode(200)
  async launch(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    const me = await this.requireEditor(req, orgId);
    const p = await this.requireProject(orgId, projectId, true);
    if (p.launchedAt)
      throw new BadRequestException({
        message: 'Project is already launched.',
      });
    const d = (p.draft ?? {}) as DraftSaveBody['draft'] & object;
    validateConfig(d);
    const days = checkDays(d.backfillDays);
    const out = await db.transaction(async (tx) => {
      await tx.insert(schema.projectConfig).values({
        projectId,
        version: 1,
        zones: d.zones!,
        markets: d.markets!,
        createdBy: me.userId,
      });
      const [u] = await tx
        .update(schema.project)
        .set({
          launchedAt: new Date(),
          ...(days ? { backfillDays: days } : {}),
        })
        .where(eq(schema.project.id, projectId))
        .returning();
      return u;
    });
    this.fetcher.kick();
    draftDomainLater(projectId);
    return out;
  }

  /** One plain-English intent -> a launched semantic project (buckets built by the server). */
  @Post('from-intent')
  async createFromIntent(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: { intent?: string; backfillDays?: number },
  ) {
    const me = await this.requireEditor(req, orgId);
    if (!body?.intent?.trim())
      throw new BadRequestException({ message: 'intent is required.' });
    return this.projects.createFromIntent(
      orgId,
      me.userId,
      body.intent,
      body.backfillDays,
    );
  }

  /** Sonnet with web search drafts a spec from one intent. Nothing is saved. */
  @Post('draft-spec')
  @HttpCode(200)
  async draftSpec(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: { intent?: string; backfillDays?: number },
  ) {
    await this.requireEditor(req, orgId);
    return this.projects.draftSpec(body?.intent ?? '', body?.backfillDays);
  }

  /** Dry run of a spec on the last day of GDELT + similar projects. Nothing is saved. */
  @Post('preview')
  @HttpCode(200)
  async preview(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: { spec?: unknown; projectId?: string },
  ) {
    await this.requireEditor(req, orgId);
    return this.projects.preview(orgId, body?.spec, body?.projectId);
  }

  /** Create a launched semantic project from a spec written by hand (409 if one this close exists). */
  @Post('from-spec')
  async createFromSpecRoute(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: { spec?: unknown; allowSimilar?: boolean },
  ) {
    const me = await this.requireEditor(req, orgId);
    return this.projects.createFromSpec(orgId, me.userId, body?.spec, {
      allowSimilar: !!body?.allowSimilar,
    });
  }

  /** The project's spec for the edit dialog. */
  @Get(':projectId/spec')
  async getSpec(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    return this.projects.getSpec(orgId, projectId);
  }

  /** Save a spec into this project: launches a draft, or edits a running project's buckets. */
  @Put(':projectId/spec')
  async putSpec(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: { spec?: unknown; allowSimilar?: boolean; refetch?: boolean },
  ) {
    const me = await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    return this.projects.createFromSpec(orgId, me.userId, body?.spec, {
      projectId,
      allowSimilar: !!body?.allowSimilar,
      refetch: !!body?.refetch,
    });
  }

  /** Run the classifier-domain step again (it also falls back on its own). */
  @Post(':projectId/setup/domain')
  @HttpCode(202)
  async retryDomain(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    draftDomainLater(projectId);
    return { ok: true };
  }

  @Post()
  async create(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: CreateProjectBody,
  ) {
    const me = await this.requireEditor(req, orgId);
    if (!body.name?.trim())
      throw new BadRequestException({ message: 'name is required.' });
    return this.projects.createAndLaunch(orgId, me.userId, body);
  }

  @Get(':projectId/config')
  async getConfig(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const [c] = await db
      .select()
      .from(schema.projectConfig)
      .where(eq(schema.projectConfig.projectId, projectId))
      .orderBy(desc(schema.projectConfig.version))
      .limit(1);
    return c ?? null;
  }

  /** Saves a new config version. Old articles stay; new files use the new rules. */
  @Put(':projectId/config')
  async putConfig(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: ConfigBody,
  ) {
    const me = await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    validateConfig(body);
    const [{ v }] = await db
      .select({ v: max(schema.projectConfig.version) })
      .from(schema.projectConfig)
      .where(eq(schema.projectConfig.projectId, projectId));
    const [c] = await db
      .insert(schema.projectConfig)
      .values({
        projectId,
        version: (v ?? 0) + 1,
        zones: body.zones,
        markets: body.markets,
        metadata: body.metadata ?? null,
        createdBy: me.userId,
      })
      .returning();
    this.fetcher.kick();
    return c;
  }

  /** Change fetch settings. A bigger window starts filling the extra days right away. */
  @Patch(':projectId')
  async settings(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: ProjectSettingsBody,
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    const days = checkDays(body.backfillDays);
    if (!days) throw new BadRequestException({ message: 'Nothing to change.' });
    const [p] = await db
      .update(schema.project)
      .set({ backfillDays: days })
      .where(eq(schema.project.id, projectId))
      .returning();
    this.fetcher.kick();
    return p;
  }

  /** Stop fetching for this project. Its articles stay. */
  @Post(':projectId/pause')
  @HttpCode(200)
  async pause(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    return this.setPaused(req, orgId, projectId, true);
  }

  /** Start fetching again; catches up on what it missed (within its window). */
  @Post(':projectId/resume')
  @HttpCode(200)
  async resume(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    return this.setPaused(req, orgId, projectId, false);
  }

  private async setPaused(
    req: Request,
    orgId: string,
    projectId: string,
    paused: boolean,
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    const [p] = await db
      .update(schema.project)
      .set({ fetchPaused: paused })
      .where(eq(schema.project.id, projectId))
      .returning();
    if (!paused) this.fetcher.kick();
    return p;
  }

  /** Deletes the project with its articles and ingest log. */
  @Delete(':projectId')
  @HttpCode(204)
  async remove(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireEditor(req, orgId);
    await this.requireProject(orgId, projectId, true);
    await db.delete(schema.project).where(eq(schema.project.id, projectId));
  }

  /** Newest kept articles first. */
  /** Buckets of a semantic project with article counts; [] for theme (zones/markets) projects. */
  @Get(':projectId/buckets')
  async buckets(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const { rows } = await pool.query<{
      id: string;
      name: string;
      description: string | null;
      keywords: string[];
      threshold: number;
      examples: number;
      articles: number;
      articles_24h: number;
    }>(
      `SELECT b.id, b.name, b.description, b.keywords, b.threshold,
              (SELECT count(*)::int FROM bucket_example e WHERE e.bucket_id = b.id AND e.kind = 'example') AS examples,
              count(a.gkg_record_id)::int AS articles,
              count(a.gkg_record_id) FILTER (WHERE a.ts > now() - interval '24 hours')::int AS articles_24h
       FROM project_bucket b
       LEFT JOIN article_bucket ab ON ab.bucket_id = b.id AND ab.is_primary
       LEFT JOIN article a ON a.project_id = ab.project_id AND a.gkg_record_id = ab.gkg_record_id
       WHERE b.project_id = $1
       GROUP BY b.id ORDER BY b.created_at`,
      [projectId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      keywords: r.keywords,
      threshold: r.threshold,
      examples: r.examples,
      articles: r.articles,
      articles24h: r.articles_24h,
    }));
  }

  @Get(':projectId/articles')
  async articles(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('limit') limit?: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const n = Math.min(Math.max(Number(limit) || 50, 1), 500);
    return db
      .select()
      .from(schema.article)
      .where(eq(schema.article.projectId, projectId))
      .orderBy(desc(schema.article.ts))
      .limit(n);
  }

  /**
   * Stories ranked by ln(1+outlets) + ln(1+articles) + recency.
   * ?status=active (default) | dormant, ?limit=1-200 (default 20).
   */
  @Get(':projectId/stories')
  async storyList(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    if (status && status !== 'active' && status !== 'dormant')
      throw new BadRequestException('status must be active or dormant');
    const n = Math.min(Math.max(Number(limit) || 20, 1), 200);
    return this.stories.stories(
      projectId,
      n,
      status as 'active' | 'dormant' | undefined,
    );
  }

  /** Backfill progress: how many of the window's 15-min files are done. */
  @Get(':projectId/ingest')
  async ingest(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const [proj] = await db
      .select({
        backfillDays: schema.project.backfillDays,
        fetchPaused: schema.project.fetchPaused,
      })
      .from(schema.project)
      .where(eq(schema.project.id, projectId));
    const l = schema.ingestLog;
    const rows = await db
      .select({ status: l.status, files: count() })
      .from(l)
      .where(eq(l.projectId, projectId))
      .groupBy(l.status);
    const [{ n }] = await db
      .select({ n: count() })
      .from(schema.article)
      .where(eq(schema.article.projectId, projectId));
    // Most recently processed files, for the row list on the project page.
    const files = await db
      .select({
        stamp: l.fileStamp,
        status: l.status,
        rows: l.rowCount,
        attempts: l.attempts,
        error: l.error,
        at: l.updatedAt,
      })
      .from(l)
      .where(eq(l.projectId, projectId))
      .orderBy(desc(l.updatedAt))
      .limit(50);
    return {
      serverFetchOn: this.fetcher.enabled,
      paused: proj.fetchPaused,
      backfillDays: proj.backfillDays,
      filesTotal: filesFor(proj.backfillDays),
      byStatus: Object.fromEntries(rows.map((r) => [r.status, r.files])),
      articles: n,
      files,
    };
  }

  /** The project if this workspace can see it (its own, or a supply chain). `edit`: refuse supply chains. */
  private async requireProject(orgId: string, projectId: string, edit = false) {
    const [p] = await db
      .select()
      .from(schema.project)
      .where(and(eq(schema.project.id, projectId), visibleTo(orgId)));
    if (!p) throw new NotFoundException({ message: 'Project not found.' });
    if (edit) assertEditable(p);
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
