import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, count, eq, isNull, lt } from 'drizzle-orm';
import { encode } from 'he';
import { db, schema } from '../db/client';
import { sendMail } from '../mail/mailer';
import { welcomeEmail } from '../mail/templates';

const t = schema.waitlistSignup;

// Anyone who signs up gets the welcome email once their onboarding settles:
// when they finish or close the modal, or after BACKSTOP_MINUTES if they just leave.
const BACKSTOP_MINUTES = 15;
const SWEEP_EVERY_MS = 60_000;

// Unsubscribe links are signed, so no extra column or lookup token is needed.
// Not in the welcome email (a personal note, not a newsletter); kept for later updates.
const secret = () => process.env.BETTER_AUTH_SECRET ?? '';
export const unsubscribeSignature = (email: string) =>
  createHmac('sha256', secret())
    .update(`waitlist-unsubscribe:${email}`)
    .digest('base64url');

export const validUnsubscribe = (email: string, signature: string) => {
  const expected = Buffer.from(unsubscribeSignature(email));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
};

export const unsubscribeUrl = (email: string) => {
  const base = process.env.BETTER_AUTH_URL ?? 'http://localhost:4000';
  const query = new URLSearchParams({
    e: email,
    s: unsubscribeSignature(email),
  });
  return `${base}/api/waitlist/unsubscribe?${query}`;
};

/**
 * Sends the welcome email to this signup unless it already went out or they unsubscribed.
 * The row is claimed first (welcome_sent_at set atomically), so two triggers racing
 * each other still send only one email. Never throws.
 */
export async function sendWelcome(email: string) {
  try {
    const [row] = await db
      .update(t)
      .set({ welcomeSentAt: new Date() })
      .where(
        and(
          eq(t.email, email),
          isNull(t.welcomeSentAt),
          isNull(t.unsubscribedAt),
        ),
      )
      .returning();
    if (!row) return;
    const sent = await sendMail({
      to: row.email,
      ...welcomeEmail(row.name),
      replyTo: process.env.WAITLIST_REPLY_TO || undefined,
    });
    // Provider refused it: release the claim so the backstop sweep retries next minute.
    if (!sent)
      await db
        .update(t)
        .set({ welcomeSentAt: null })
        .where(eq(t.email, row.email));
    // Onboarding has settled, so the owner's note carries their answers. Once per signup.
    else await notifyOwner(row);
  } catch (err) {
    console.error(
      `[waitlist] welcome email failed to=${email}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Tells the owner someone joined, with their onboarding answers
 * (to WAITLIST_NOTIFY_TO, else GMAIL_USER). Off when neither is set. Never throws.
 */
export async function notifyOwner(row: typeof t.$inferSelect) {
  const to = process.env.WAITLIST_NOTIFY_TO || process.env.GMAIL_USER;
  if (!to) return;
  try {
    const [{ total }] = await db.select({ total: count() }).from(t);
    const role =
      row.role === 'other' && row.roleOther
        ? `other (${row.roleOther})`
        : row.role;
    const fields: [string, string | null | undefined][] = [
      ['Email', row.email],
      ['Name', row.name],
      ['Role', role],
      ['Interests', row.interests?.join(', ')],
      ['Note', row.note],
      [
        'Onboarding',
        row.onboardingStepReached >= 4
          ? 'finished'
          : `left at step ${row.onboardingStepReached} of 4`,
      ],
      ['Joined', row.createdAt.toISOString()],
    ];
    const shown = fields.map(([k, v]) => [k, v || '—'] as const);
    await sendMail({
      to,
      subject: `Waitlist #${total}: ${row.name || row.email}`,
      text: shown.map(([k, v]) => `${k}: ${v}`).join('\n'),
      html: `<table style="font:14px/1.5 system-ui,sans-serif">${shown
        .map(
          ([k, v]) =>
            `<tr><td style="color:#666;padding-right:12px;vertical-align:top">${k}</td><td style="white-space:pre-wrap">${encode(v)}</td></tr>`,
        )
        .join('')}</table>`,
    });
  } catch (err) {
    console.error(
      '[waitlist] owner notify failed:',
      err instanceof Error ? err.message : err,
    );
  }
}

/** Backstop: welcomes signups who left without finishing or closing the modal. */
@Injectable()
export class WelcomeSweeper implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  onModuleInit() {
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      const cutoff = new Date(Date.now() - BACKSTOP_MINUTES * 60_000);
      const due = await db
        .select({ email: t.email })
        .from(t)
        .where(
          and(
            isNull(t.welcomeSentAt),
            isNull(t.unsubscribedAt),
            lt(t.createdAt, cutoff),
          ),
        )
        .limit(50);
      for (const { email } of due) await sendWelcome(email);
    } catch (err) {
      console.error(
        '[waitlist] welcome sweep failed:',
        err instanceof Error ? err.message : err,
      );
    } finally {
      this.running = false;
    }
  }
}
