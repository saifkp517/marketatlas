import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { publish } from '../realtime/bus';

export type AuditAction =
  | 'invite.sent'
  | 'invite.resent'
  | 'invite.revoked'
  | 'invite.role_changed'
  | 'invite.accepted'
  | 'invite.declined'
  | 'member.removed'
  | 'member.left'
  | 'member.role_changed'
  | 'owner.transferred';

// Records the event and pushes it live to everyone in the workspace (and, for removals,
// to the person who just left it).
export async function audit(event: {
  organizationId: string;
  actorId: string | null;
  action: AuditAction;
  targetEmail?: string | null;
  data?: Record<string, unknown>;
  alsoNotify?: string[];
}) {
  const { alsoNotify = [], ...row } = event;
  const [saved] = await db.insert(schema.auditEvent).values(row).returning();
  const [actor] = row.actorId
    ? await db
        .select({ name: schema.user.name, email: schema.user.email })
        .from(schema.user)
        .where(eq(schema.user.id, row.actorId))
    : [];
  const members = await db
    .select({ userId: schema.member.userId })
    .from(schema.member)
    .where(eq(schema.member.organizationId, row.organizationId));
  publish([...members.map((m) => m.userId), ...alsoNotify], {
    type: 'activity',
    organizationId: row.organizationId,
    event: { ...saved, actor: actor?.name || actor?.email || 'Someone' },
  });
}
