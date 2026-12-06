import {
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
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import {
  createToken,
  listTokens,
  McpAccess,
  MCP_ACCESS_CONFIG,
  revokeToken,
  TokenLimit,
} from '../agent/mcp-access';
import { WorkspaceMcp } from '../agent/workspace-mcp';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';
import { WatchService } from '../watch/watch.service';
import { ProjectsService } from './projects.service';

export class CreateTokenBody {
  name!: string;
}

// The project's MCP endpoint for outside clients (src/agent/mcp-access.ts) and the personal
// access tokens that open it. The endpoint takes the token as a Bearer; it does not use the
// browser session. The token routes need a signed-in member and only ever show their own tokens.
@ApiTags('mcp')
@Controller('api/workspaces/:orgId/projects/:projectId/mcp')
export class McpController {
  private readonly access = new McpAccess(pool, (projectId) => ({
    pool,
    projectId,
  }));

  /** Streamable HTTP: one JSON-RPC message in, one JSON response out. */
  @Post()
  @HttpCode(200)
  async rpc(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: unknown,
  ) {
    const r = await this.access.handle({
      orgId,
      projectId,
      authorization: req.headers.authorization,
      message: body,
    });
    res.status(r.status);
    for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
    return r.body;
  }

  // No server-initiated stream: the spec lets a server answer GET and DELETE with 405.
  @Get()
  noStream(@Res() res: Response) {
    res.status(405).setHeader('allow', 'POST').end();
  }

  @Delete()
  noSession(@Res() res: Response) {
    res.status(405).setHeader('allow', 'POST').end();
  }

  @Get('tokens')
  async tokens(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    return listTokens(pool, { projectId }, me.userId);
  }

  /** Returns the token itself once; it can not be read again. */
  @Post('tokens')
  async create(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Body() body: CreateTokenBody,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > MCP_ACCESS_CONFIG.maxNameLength)
      throw new BadRequestException({
        message: `name is required (at most ${MCP_ACCESS_CONFIG.maxNameLength} characters).`,
      });
    try {
      return await createToken(pool, {
        scope: { projectId },
        userId: me.userId,
        name,
      });
    } catch (e) {
      if (e instanceof TokenLimit)
        throw new ConflictException({ message: e.message });
      throw e;
    }
  }

  @Delete('tokens/:tokenId')
  @HttpCode(200)
  async revoke(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('projectId') projectId: string,
    @Param('tokenId', new ParseUUIDPipe()) tokenId: string,
  ) {
    const me = await this.requireMember(req, orgId);
    await this.requireProject(orgId, projectId);
    if (!(await revokeToken(pool, { projectId }, me.userId, tokenId)))
      throw new NotFoundException({ message: 'Token not found.' });
    return { revoked: true };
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

// The workspace MCP gateway (src/agent/workspace-mcp.ts): an outside agent sets up projects and
// watches with a workspace-scoped token. Same token routes as above, one level up.
@ApiTags('mcp')
@Controller('api/workspaces/:orgId/mcp')
export class WorkspaceMcpController {
  private readonly gateway: WorkspaceMcp;

  constructor(watches: WatchService, projects: ProjectsService) {
    this.gateway = new WorkspaceMcp({
      db: pool,
      watches,
      kick: () => projects.kick(),
    });
  }

  @Post()
  @HttpCode(200)
  async rpc(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('orgId') orgId: string,
    @Body() body: unknown,
  ) {
    const r = await this.gateway.handle({
      orgId,
      authorization: req.headers.authorization,
      message: body,
    });
    res.status(r.status);
    for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
    return r.body;
  }

  @Get()
  noStream(@Res() res: Response) {
    res.status(405).setHeader('allow', 'POST').end();
  }

  @Delete()
  noSession(@Res() res: Response) {
    res.status(405).setHeader('allow', 'POST').end();
  }

  @Get('tokens')
  async tokens(@Req() req: Request, @Param('orgId') orgId: string) {
    const me = await requireMember(req, orgId);
    return listTokens(pool, { orgId }, me.userId);
  }

  /** Returns the token itself once; it can not be read again. */
  @Post('tokens')
  async create(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Body() body: CreateTokenBody,
  ) {
    const me = await requireMember(req, orgId);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > MCP_ACCESS_CONFIG.maxNameLength)
      throw new BadRequestException({
        message: `name is required (at most ${MCP_ACCESS_CONFIG.maxNameLength} characters).`,
      });
    try {
      return await createToken(pool, {
        scope: { orgId },
        userId: me.userId,
        name,
      });
    } catch (e) {
      if (e instanceof TokenLimit)
        throw new ConflictException({ message: e.message });
      throw e;
    }
  }

  @Delete('tokens/:tokenId')
  @HttpCode(200)
  async revoke(
    @Req() req: Request,
    @Param('orgId') orgId: string,
    @Param('tokenId', new ParseUUIDPipe()) tokenId: string,
  ) {
    const me = await requireMember(req, orgId);
    if (!(await revokeToken(pool, { orgId }, me.userId, tokenId)))
      throw new NotFoundException({ message: 'Token not found.' });
    return { revoked: true };
  }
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
