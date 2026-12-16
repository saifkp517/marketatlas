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
  MCP_ACCESS_CONFIG,
  revokeToken,
  TokenLimit,
} from './mcp-access';
import { WorkspaceMcp } from './workspace-mcp';
import { auth } from '../auth/auth';
import { db, pool, schema } from '../db/client';

export class CreateTokenBody {
  name!: string;
}

// The workspace MCP gateway (src/agent/workspace-mcp.ts): an outside agent searches
// the headline corpus with a workspace token, sent as a Bearer. The token routes need a signed-in
// member and only ever show their own tokens.
@ApiTags('mcp')
@Controller('api/workspaces/:orgId/mcp')
export class McpController {
  private readonly gateway: WorkspaceMcp;

  constructor() {
    this.gateway = new WorkspaceMcp({ db: pool });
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
    return listTokens(pool, orgId, me.userId);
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
        orgId,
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
    if (!(await revokeToken(pool, orgId, me.userId, tokenId)))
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
