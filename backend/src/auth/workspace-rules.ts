import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from 'better-auth/api';
import { and, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { db, schema } from '../db/client';
import { sendMail } from '../mail/mailer';
import { notify } from '../notifications/notify';
import { acceptedEmail } from '../mail/templates';

// The few workspace rules Better Auth doesn't have. It already enforces role permissions,
// "only owners touch the Owner role", "the last owner can't leave or be removed", member
// and invite caps, duplicate and existing-member invites, and rate limits (auth.ts).

const forbid = (message: string) => new APIError('FORBIDDEN', { message });

type Body = Record<string, unknown> | undefined;
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

async function memberById(id: string) {
  const [m] = await db
    .select()
    .from(schema.member)
    .where(eq(schema.member.id, id));
  return m;
}
async function emailOf(userId: string) {
  const [u] = await db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, userId));
  return u?.email ?? null;
}
export async function orgName(id: string) {
  const [o] = await db
    .select({ name: schema.organization.name })
    .from(schema.organization)
    .where(eq(schema.organization.id, id));
  return o?.name ?? 'a workspace';
}
export const roleName = (role: string) =>
  role.charAt(0).toUpperCase() + role.slice(1);
export const article = (role: string) => (/^[aeiou]/i.test(role) ? 'an' : 'a');
const actorName = (session: { user: { name: string; email: string } } | null) =>
  session?.user.name || session?.user.email || 'Someone';

// A removed member loses access right away: their sessions stop pointing at the workspace.
async function dropFromSessions(userId: string, organizationId: string) {
  await db
    .update(schema.session)
    .set({ activeOrganizationId: null })
    .where(
      and(
        eq(schema.session.userId, userId),
        eq(schema.session.activeOrganizationId, organizationId),
      ),
    );
}

export const beforeHook = createAuthMiddleware(async (ctx) => {
  const body = ctx.body as Body;

  if (ctx.path === '/organization/update-member-role') {
    const session = await getSessionFromCtx(ctx);
    const memberId = str(body?.memberId);
    if (!session || !memberId) return;
    const target = await memberById(memberId);
    // Better Auth lets an owner change their own role when there are other owners.
    if (target?.userId === session.user.id)
      throw forbid("You can't change your own role.");
  }
});

export const afterHook = createAuthMiddleware(async (ctx) => {
  const returned = ctx.context.returned as Record<string, unknown> | undefined;
  if (!returned || returned instanceof Error || returned instanceof Response)
    return;
  const session = ctx.context.session ?? (await getSessionFromCtx(ctx));
  const actorId = session?.user.id ?? null;
  const body = ctx.body as Body;

  switch (ctx.path) {
    case '/organization/invite-member': {
      const inv = returned as {
        organizationId: string;
        email: string;
        role: string;
      };
      await audit({
        organizationId: inv.organizationId,
        actorId,
        action: body?.resend ? 'invite.resent' : 'invite.sent',
        targetEmail: inv.email,
        data: { role: inv.role },
      });
      break;
    }
    case '/organization/cancel-invitation': {
      const inv = returned as { organizationId: string; email: string };
      await audit({
        organizationId: inv.organizationId,
        actorId,
        action: 'invite.revoked',
        targetEmail: inv.email,
      });
      break;
    }
    case '/organization/reject-invitation': {
      const inv = (returned.invitation ?? returned) as {
        organizationId: string;
        email: string;
      };
      await audit({
        organizationId: inv.organizationId,
        actorId,
        action: 'invite.declined',
        targetEmail: inv.email,
      });
      break;
    }
    case '/organization/update-member-role': {
      const m = returned as {
        organizationId: string;
        userId: string;
        role: string;
      };
      await audit({
        organizationId: m.organizationId,
        actorId,
        action: 'member.role_changed',
        targetEmail: await emailOf(m.userId),
        data: { role: m.role },
      });
      const org = await orgName(m.organizationId);
      await notify({
        userId: m.userId,
        organizationId: m.organizationId,
        kind: 'member.role_changed',
        title: `You're now ${article(m.role)} ${roleName(m.role)} in ${org}`,
        body: `${actorName(session)} changed your role in ${org} to ${roleName(m.role)}.`,
      });
      break;
    }
    case '/organization/remove-member': {
      const m = (returned.member ?? returned) as {
        organizationId: string;
        userId: string;
      };
      await dropFromSessions(m.userId, m.organizationId);
      await audit({
        organizationId: m.organizationId,
        actorId,
        action: 'member.removed',
        targetEmail: await emailOf(m.userId),
        alsoNotify: [m.userId],
      });
      const org = await orgName(m.organizationId);
      await notify({
        userId: m.userId,
        organizationId: m.organizationId,
        kind: 'member.removed',
        title: `You were removed from ${org}`,
        body: `${actorName(session)} removed you from ${org}. You no longer have access to its projects and alerts.`,
      });
      break;
    }
    case '/organization/leave': {
      const m = returned as { organizationId: string; userId: string };
      await dropFromSessions(m.userId, m.organizationId);
      await audit({
        organizationId: m.organizationId,
        actorId,
        action: 'member.left',
        targetEmail: await emailOf(m.userId),
      });
      break;
    }
  }
});

// Accepting: log it and tell the person who sent the invite. (When they joined is member.createdAt.)
export async function onInvitationAccepted({
  invitation,
  user,
  organization,
}: {
  invitation: {
    id: string;
    organizationId: string;
    inviterId: string;
    email: string;
  };
  user: { id: string; name: string; email: string };
  organization: { name: string };
}) {
  await audit({
    organizationId: invitation.organizationId,
    actorId: user.id,
    action: 'invite.accepted',
    targetEmail: invitation.email,
  });
  const inviterEmail = await emailOf(invitation.inviterId);
  if (inviterEmail)
    void sendMail({
      to: inviterEmail,
      subject: `${user.name || user.email} joined ${organization.name}`,
      html: acceptedEmail(user.name || user.email, organization.name),
    });
}
