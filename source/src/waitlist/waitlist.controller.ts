import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { notifyOwner, sendWelcome, validUnsubscribe } from './welcome';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ['analyst', 'journalist', 'researcher', 'other'] as const;
// Keep in sync with the chips in waitlist/src/OnboardingModal.tsx.
export const WAITLIST_INTERESTS = [
  'geopolitics',
  'business',
  'tech',
  'climate',
  'energy',
  'health',
  'sports',
  'culture',
] as const;
type Role = (typeof ROLES)[number];

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const email = (value: unknown) => {
  if (
    typeof value !== 'string' ||
    value.length > 254 ||
    !EMAIL.test(value.trim())
  )
    throw new BadRequestException('A valid email is required.');
  return value.trim().toLowerCase();
};

// Optional short text: undefined = leave as is, null/"" = clear.
const text = (value: unknown, field: string, max = 120) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string')
    throw new BadRequestException(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max)
    throw new BadRequestException(`${field} is too long.`);
  return trimmed || null;
};

// undefined = leave as is; null or [] = clear. Unknown values are rejected, duplicates dropped.
const interests = (value: unknown) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (!Array.isArray(value))
    throw new BadRequestException('interests must be a list.');
  const picked = [
    ...new Set(
      (value as unknown[]).map((v) =>
        typeof v === 'string' ? v.toLowerCase() : v,
      ),
    ),
  ];
  if (
    !picked.every((v) => (WAITLIST_INTERESTS as readonly unknown[]).includes(v))
  )
    throw new BadRequestException('Unknown interest.');
  return picked.length ? (picked as string[]) : null;
};

type PatchBody = {
  email?: unknown;
  token?: unknown;
  name?: unknown;
  role?: unknown;
  role_other?: unknown;
  interests?: unknown;
  note?: unknown;
  onboarding_step_reached?: unknown;
  // Sent when the modal is closed or finished; triggers the welcome email.
  onboarding_closed?: unknown;
};

// Public endpoints used by the waitlist landing page. No session: signup returns a
// token that proves the same browser is filling in the onboarding answers.
@Controller('api/waitlist')
export class WaitlistController {
  @Post()
  @HttpCode(201)
  async join(@Body() body: { email?: unknown }) {
    const address = email(body?.email);
    const token = randomBytes(24).toString('base64url');
    const [row] = await db
      .insert(schema.waitlistSignup)
      .values({ email: address, tokenHash: hash(token) })
      .onConflictDoNothing({ target: schema.waitlistSignup.email })
      .returning({ id: schema.waitlistSignup.id });
    if (!row) throw new ConflictException('Already on the waitlist.');
    // Not awaited: the signup response doesn't wait on the mail provider.
    void notifyOwner(address);
    return { token };
  }

  // Saves onboarding answers as each step completes. Only fields present are changed.
  @Patch()
  @HttpCode(204)
  async update(@Body() body: PatchBody) {
    const address = email(body?.email);
    if (typeof body.token !== 'string' || !body.token)
      throw new BadRequestException('token is required.');

    let role: Role | null | undefined;
    if (body.role === undefined) role = undefined;
    else if (body.role === null) role = null;
    else if (
      typeof body.role === 'string' &&
      (ROLES as readonly string[]).includes(body.role.toLowerCase())
    )
      role = body.role.toLowerCase() as Role;
    else throw new BadRequestException('Unknown role.');

    let step: number | undefined;
    if (body.onboarding_step_reached !== undefined) {
      const n = Number(body.onboarding_step_reached);
      if (!Number.isInteger(n) || n < 1 || n > 4)
        throw new BadRequestException('onboarding_step_reached must be 1-4.');
      step = n;
    }

    const changes = {
      name: text(body.name, 'name', 80),
      role,
      roleOther: text(body.role_other, 'role_other', 80),
      interests: interests(body.interests),
      note: text(body.note, 'note', 1000),
      onboardingStepReached: step,
    };
    const set = Object.fromEntries(
      Object.entries(changes).filter(([, v]) => v !== undefined),
    );

    const [current] = await db
      .select({ step: schema.waitlistSignup.onboardingStepReached })
      .from(schema.waitlistSignup)
      .where(
        and(
          eq(schema.waitlistSignup.email, address),
          eq(schema.waitlistSignup.tokenHash, hash(body.token)),
        ),
      );
    if (!current) throw new NotFoundException('Signup not found.');
    // Going Back never lowers the furthest step reached.
    if (step !== undefined && step < current.step)
      delete set.onboardingStepReached;
    if (Object.keys(set).length > 0)
      await db
        .update(schema.waitlistSignup)
        .set(set)
        .where(eq(schema.waitlistSignup.email, address));

    // Onboarding is over (finished or modal closed): welcome them, with the name if given.
    // Not awaited, so the page isn't held up by the mail provider. Sends at most once.
    if (step === 4 || body.onboarding_closed === true)
      void sendWelcome(address);
  }

  // Link in the welcome email (GET) and one-click unsubscribe from mail clients (POST).
  @Get('unsubscribe')
  @Header('Content-Type', 'text/html; charset=utf-8')
  unsubscribeLink(@Query('e') e: unknown, @Query('s') s: unknown) {
    return this.unsubscribe(e, s);
  }

  @Post('unsubscribe')
  @HttpCode(200)
  @Header('Content-Type', 'text/html; charset=utf-8')
  unsubscribeOneClick(@Query('e') e: unknown, @Query('s') s: unknown) {
    return this.unsubscribe(e, s);
  }

  private async unsubscribe(e: unknown, s: unknown) {
    if (
      typeof e !== 'string' ||
      typeof s !== 'string' ||
      !validUnsubscribe(e, s)
    )
      throw new BadRequestException('This unsubscribe link is not valid.');
    await db
      .update(schema.waitlistSignup)
      .set({ unsubscribedAt: new Date() })
      .where(
        and(
          eq(schema.waitlistSignup.email, e),
          isNull(schema.waitlistSignup.unsubscribedAt),
        ),
      );
    return `<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribed</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b0d10;color:#e8e5de;font:16px/1.5 system-ui,sans-serif"><p>You're unsubscribed. You won't get any more MarketAtlas emails.</p></body>`;
  }
}
