import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { sendMail } from '../mail/mailer';
import { noticeEmail } from '../mail/templates';
import { publish } from '../realtime/bus';

const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';

export type NoticeKind =
  'member.role_changed' | 'member.removed' | 'owner.transferred';

// Tells one person something happened to them: in the app (live) and by email.
export async function notify(n: {
  userId: string;
  organizationId: string;
  kind: NoticeKind;
  title: string;
  body: string;
}) {
  const [saved] = await db.insert(schema.notification).values(n).returning();
  publish([n.userId], { type: 'notification', notification: saved });
  const [u] = await db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, n.userId));
  if (u)
    void sendMail({
      to: u.email,
      subject: n.title,
      html: noticeEmail(n.title, n.body, frontendUrl),
    });
}
