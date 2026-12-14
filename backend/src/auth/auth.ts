import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { emailOTP, organization } from 'better-auth/plugins';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { sendMail } from '../mail/mailer';
import { codeEmail, inviteEmail } from '../mail/templates';
import { issueInviteToken } from '../invites/tokens';
import { ac, roles } from './permissions';
import { afterHook, beforeHook, onInvitationAccepted } from './workspace-rules';

export const SEAT_LIMIT = 100;

const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';

// Origins allowed to call the API with cookies: FRONTEND_URL plus the deployed Vercel app.
export const allowedOrigins = [frontendUrl, 'https://marketatlas-d6yg.vercel.app'];
const secure = frontendUrl.startsWith('https://');

// Better Auth config. Its tables live in src/db/auth-schema.ts.
// Sign-in is passwordless: a 6-digit email code (or Google). Signing in with a new email
// creates the account; the first-run setup then collects name, role, org, etc.
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  trustedOrigins: allowedOrigins,
  // In production the browser reaches the API through the app's own domain: Vercel rewrites
  // /api/* to this server (frontend/next.config.ts) and BETTER_AUTH_URL is the app's URL, so
  // the auth cookies are first-party. A cookie set for the duckdns domain from the vercel.app
  // page would be third-party, and browsers that block those dropped the OAuth state cookie
  // (state_mismatch).
  advanced: {
    ...(secure && {
      defaultCookieAttributes: { sameSite: 'lax', secure: true },
    }),
    // Behind Vercel + nginx, x-forwarded-for is "visitor, vercel" and Better Auth resolves no
    // IP from a multi-hop chain; Vercel's x-real-ip is the visitor.
    ipAddress: { ipAddressHeaders: ['x-real-ip', 'x-forwarded-for'] },
  },
  user: {
    // Dev only, so sign-up can be retested: removes the account, its sessions and the
    // workspaces it owns. Needs a fresh session (signed in within the last day).
    deleteUser: {
      enabled: process.env.NODE_ENV !== 'production',
      beforeDelete: async (user) => {
        const owned = await db
          .select({ id: schema.member.organizationId })
          .from(schema.member)
          .where(
            and(
              eq(schema.member.userId, user.id),
              eq(schema.member.role, 'owner'),
            ),
          );
        if (owned.length)
          await db.delete(schema.organization).where(
            inArray(
              schema.organization.id,
              owned.map((o) => o.id),
            ),
          );
      },
    },
    additionalFields: {
      // What the user does (analyst, researcher, ...). Set during first-run setup.
      role: { type: 'string', required: false, input: true },
    },
  },
  socialProviders: process.env.GOOGLE_CLIENT_ID
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
        },
      }
    : undefined,
  plugins: [
    emailOTP({
      otpLength: 6,
      expiresIn: 600, // 10 minutes
      allowedAttempts: 5,
      storeOTP: 'hashed',
      sendVerificationOTP: async ({ email, otp }) => {
        void sendMail({
          to: email,
          subject: `${otp} is your MarketAtlas code`,
          html: codeEmail(otp),
        });
      },
    }),
    organization({
      ac,
      roles,
      invitationExpiresIn: 7 * 24 * 60 * 60, // 7 days
      // Better Auth's own cap; the Members page shows it as seats (members + pending invites).
      membershipLimit: SEAT_LIMIT,
      // Inviting someone who already has a pending invite fails; the UI offers "Resend".
      cancelPendingInvitationsOnReInvite: false,
      schema: {
        invitation: {
          additionalFields: {
            // Set by the server only, never sent to the browser (see src/invites/tokens.ts).
            tokenHash: {
              type: 'string',
              required: false,
              input: false,
              returned: false,
            },
          },
        },
      },
      organizationHooks: {
        afterAcceptInvitation: onInvitationAccepted,
      },
      sendInvitationEmail: async ({ id, email, inviter, organization }) => {
        const name = inviter.user.name || inviter.user.email;
        // The link carries a one-time token, not the invitation id. See src/invites.
        const token = await issueInviteToken(id);
        void sendMail({
          to: email,
          subject: `${name} invited you to ${organization.name} on MarketAtlas`,
          html: inviteEmail(
            name,
            organization.name,
            `${frontendUrl}/invite/${token}`,
          ),
        });
      },
    }),
  ],
  hooks: { before: beforeHook, after: afterHook },
  // Better Auth's limiter (per IP and path). On in dev too, so limits are testable.
  rateLimit: {
    enabled: true,
    customRules: {
      '/organization/invite-member': { window: 3600, max: 30 },
    },
  },
  databaseHooks: {
    user: {
      create: {
        // Every user gets a personal organization on sign-up; setup renames it.
        after: async (user) => {
          await auth.api.createOrganization({
            body: {
              name: `${user.name || user.email.split('@')[0]}'s workspace`,
              slug: `personal-${user.id}`.toLowerCase(),
              userId: user.id,
            },
          });
        },
      },
    },
  },
});
