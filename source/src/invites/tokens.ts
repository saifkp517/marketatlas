import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

// Makes a fresh link token for an invitation; only its hash is stored on the row.
// Re-sending replaces the hash, so older links for the same invite stop working.
export async function issueInviteToken(invitationId: string) {
  const token = randomBytes(32).toString('base64url');
  await db
    .update(schema.invitation)
    .set({ tokenHash: hash(token) })
    .where(eq(schema.invitation.id, invitationId));
  return token;
}

// The invitation a link points to, whatever its status. Single use is enforced by the
// status (pending → accepted/rejected/canceled), which also lets the page explain why.
export async function findInvitationByToken(token: string) {
  const [row] = await db
    .select({ id: schema.invitation.id })
    .from(schema.invitation)
    .where(eq(schema.invitation.tokenHash, hash(token)));
  return row?.id ?? null;
}
