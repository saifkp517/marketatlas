import {
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { WatchService } from './watch.service';

// Read-mostly view of a workspace's watches for the web app. Agents create and edit watches
// through the MCP gateway; people here only look, pause, resume or delete.
@ApiTags('watches')
@Controller('api/workspaces/:orgId/watches')
export class WatchController {
  constructor(private readonly watches: WatchService) {}

  @Get()
  async list(@Req() req: Request, @Param('orgId') orgId: string) {
    await requireMember(req, orgId);
    const rows = await this.watches.listWatches(orgId);
    return rows.map((w) => ({
      id: w.id,
      name: w.name,
      condition: w.condition,
      status: w.status,
      projectId: w.project_id,
      accounts: w.account_count,
      lastAlertAt: w.last_alert_at,
      createdAt: w.created_at,
    }));
  }

  @Get(':id')
  async get(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await requireMember(req, orgId);
    const w = await requireWatch(orgId, id);
    const { rows: accounts } = await pool.query<{
      did: string;
      handle: string;
      reason: string | null;
      followers: number | null;
    }>(
      `SELECT did, handle, reason, followers FROM watch_account WHERE watch_id = $1 ORDER BY followers DESC NULLS LAST, handle`,
      [id],
    );
    return {
      id: w.id,
      name: w.name,
      condition: w.condition,
      status: w.status,
      projectId: w.projectId,
      keywords: w.keywords,
      minAccounts: w.minAccounts,
      windowMinutes: w.windowMinutes,
      discord: !!w.discordWebhook,
      createdAt: w.createdAt,
      accounts,
    };
  }

  @Get(':id/alerts')
  async alerts(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await requireMember(req, orgId);
    await requireWatch(orgId, id);
    const rows = await this.watches.getAlerts(id, 50);
    return rows.map((a) => ({
      id: a.id,
      summary: a.summary,
      llmReason: a.llm_reason,
      createdAt: a.created_at,
      evidence: (a.evidence ?? []).map((e) => ({
        handle: e.handle,
        text: e.text,
        url: postLink(e.handle, e.uri),
      })),
    }));
  }

  @Post(':id/pause')
  @HttpCode(200)
  async pause(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await requireEditor(req, orgId);
    await requireWatch(orgId, id);
    await this.watches.updateWatch(id, { status: 'paused' });
    return { status: 'paused' };
  }

  @Post(':id/resume')
  @HttpCode(200)
  async resume(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await requireEditor(req, orgId);
    await requireWatch(orgId, id);
    await this.watches.updateWatch(id, { status: 'active' });
    return { status: 'active' };
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    await requireEditor(req, orgId);
    await requireWatch(orgId, id);
    await this.watches.deleteWatch(id);
    return { deleted: true };
  }
}

/** at://did/app.bsky.feed.post/rkey -> https://bsky.app/profile/<handle>/post/<rkey> */
function postLink(handle: string, uri: string) {
  const rkey = uri.split('/').pop();
  return rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : null;
}

async function requireWatch(orgId: string, id: string) {
  const [w] = await db
    .select()
    .from(schema.watch)
    .where(
      and(eq(schema.watch.id, id), eq(schema.watch.organizationId, orgId)),
    );
  if (!w) throw new NotFoundException({ message: 'Watch not found.' });
  return w;
}

async function requireEditor(req: Request, orgId: string) {
  const m = await requireMember(req, orgId);
  if (m.role === 'viewer')
    throw new ForbiddenException({ message: 'Viewers can’t change watches.' });
  return m;
}

async function requireMember(req: Request, orgId: string) {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  if (!session) throw new UnauthorizedException({ message: 'Sign in first.' });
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
    throw new ForbiddenException({ message: "You're not in this workspace." });
  return m;
}
