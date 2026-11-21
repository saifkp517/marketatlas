import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { and, count, desc, eq, gt, inArray, max } from 'drizzle-orm';
import type { Request } from 'express';
import { audit } from '../audit/audit';
import { orgName } from '../auth/workspace-rules';
import { notify } from '../notifications/notify';
import { auth, SEAT_LIMIT } from '../auth/auth';
import { db, schema } from '../db/client';

const INVITE_ROLES = ['admin', 'member', 'viewer'];
const isManager = (role: string) => role === 'owner' || role === 'admin';

// Workspace data and actions Better Auth doesn't cover. Every route checks membership
// and role here on the server; the UI hiding buttons is only a convenience.
@Controller('api/workspaces/:orgId')
export class WorkspacesController {
  // Members (with last active time) and pending invites (with who sent them).
  @Get('overview')
  async overview(@Param('orgId') orgId: string, @Req() req: Request) {
    const me = await this.requireMember(req, orgId);
    const { member, user, invitation, session } = schema;
    const members = await db
      .select({
        id: member.id,
        userId: member.userId,
        role: member.role,
        createdAt: member.createdAt,
        name: user.name,
        email: user.email,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, orgId))
      .orderBy(member.createdAt);
    const activity = members.length
      ? await db
          .select({
            userId: session.userId,
            lastActiveAt: max(session.updatedAt),
          })
          .from(session)
          .where(
            inArray(
              session.userId,
              members.map((m) => m.userId),
            ),
          )
          .groupBy(session.userId)
      : [];
    const lastActive = new Map(activity.map((a) => [a.userId, a.lastActiveAt]));
    const invites = isManager(me.role)
      ? await db
          .select({
            id: invitation.id,
            email: invitation.email,
            role: invitation.role,
            createdAt: invitation.createdAt,
            expiresAt: invitation.expiresAt,
            inviterName: user.name,
            inviterEmail: user.email,
          })
          .from(invitation)
          .innerJoin(user, eq(user.id, invitation.inviterId))
          .where(
            // Expired ones stay listed so they can be resent or removed.
            and(
              eq(invitation.organizationId, orgId),
              eq(invitation.status, 'pending'),
            ),
          )
          .orderBy(desc(invitation.createdAt))
      : [];
    // Pending (unexpired) invites count toward seats; members can see usage too.
    const [{ pending }] = await db
      .select({ pending: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, orgId),
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, new Date()),
        ),
      );
    return {
      me: { memberId: me.id, role: me.role },
      seats: { used: members.length + pending, limit: SEAT_LIMIT },
      members: members.map((m) => ({
        ...m,
        lastActiveAt: lastActive.get(m.userId) ?? null,
      })),
      invitations: invites.map(({ inviterName, inviterEmail, ...i }) => ({
        ...i,
        invitedBy: inviterName || inviterEmail,
      })),
    };
  }

  // Change the role on an invite before it's accepted.
  @Patch('invitations/:id')
  async inviteRole(
    @Param('orgId') orgId: string,
    @Param('id') id: string,
    @Body() body: { role?: string },
    @Req() req: Request,
  ) {
    const me = await this.requireMember(req, orgId);
    if (!isManager(me.role))
      throw new ForbiddenException({
        message: 'Only owners and admins can change invites.',
      });
    const role = body?.role;
    if (!role || !INVITE_ROLES.includes(role))
      throw new BadRequestException({
        message: 'Pick Admin, Member or Viewer.',
      });
    const [inv] = await db
      .update(schema.invitation)
      .set({ role })
      .where(
        and(
          eq(schema.invitation.id, id),
          eq(schema.invitation.organizationId, orgId),
          eq(schema.invitation.status, 'pending'),
        ),
      )
      .returning({ email: schema.invitation.email });
    if (!inv)
      throw new NotFoundException({
        message: 'That invite is no longer pending.',
      });
    await audit({
      organizationId: orgId,
      actorId: me.userId,
      action: 'invite.role_changed',
      targetEmail: inv.email,
      data: { role },
    });
    return { ok: true };
  }

  // The owner hands ownership to another member and becomes an admin.
  @Post('transfer-ownership')
  async transfer(
    @Param('orgId') orgId: string,
    @Body() body: { memberId?: string },
    @Req() req: Request,
  ) {
    const me = await this.requireMember(req, orgId);
    if (me.role !== 'owner')
      throw new ForbiddenException({
        message: 'Only the owner can transfer ownership.',
      });
    const [target] = await db
      .select({
        id: schema.member.id,
        userId: schema.member.userId,
        email: schema.user.email,
      })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(
        and(
          eq(schema.member.id, body?.memberId ?? ''),
          eq(schema.member.organizationId, orgId),
        ),
      );
    if (!target)
      throw new NotFoundException({
        message: 'That person is not in this workspace.',
      });
    if (target.id === me.id)
      throw new BadRequestException({
        message: 'You already own this workspace.',
      });
    await db.transaction(async (tx) => {
      await tx
        .update(schema.member)
        .set({ role: 'owner' })
        .where(eq(schema.member.id, target.id));
      await tx
        .update(schema.member)
        .set({ role: 'admin' })
        .where(eq(schema.member.id, me.id));
    });
    await audit({
      organizationId: orgId,
      actorId: me.userId,
      action: 'owner.transferred',
      targetEmail: target.email,
    });
    const [actor] = await db
      .select({ name: schema.user.name, email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.id, me.userId));
    const org = await orgName(orgId);
    await notify({
      userId: target.userId,
      organizationId: orgId,
      kind: 'owner.transferred',
      title: `You're now the owner of ${org}`,
      body: `${actor?.name || actor?.email || 'The previous owner'} made you the owner of ${org}. They're now an admin.`,
    });
    return { ok: true };
  }

  // Who invited, removed or changed roles, newest first.
  @Get('audit')
  async auditLog(@Param('orgId') orgId: string, @Req() req: Request) {
    // Everyone in the workspace can see its activity.
    await this.requireMember(req, orgId);
    const { auditEvent: a, user } = schema;
    const rows = await db
      .select({
        id: a.id,
        action: a.action,
        targetEmail: a.targetEmail,
        data: a.data,
        createdAt: a.createdAt,
        actorName: user.name,
        actorEmail: user.email,
      })
      .from(a)
      .leftJoin(user, eq(user.id, a.actorId))
      .where(eq(a.organizationId, orgId))
      .orderBy(desc(a.createdAt))
      .limit(50);
    return rows.map(({ actorName, actorEmail, ...r }) => ({
      ...r,
      actor: actorName || actorEmail || 'Someone',
    }));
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
