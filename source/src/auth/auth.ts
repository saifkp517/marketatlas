import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { emailOTP, organization } from 'better-auth/plugins';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { codeEmail, inviteEmail, sendEmail } from './email';

const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';

// Better Auth config. Its tables live in src/db/auth-schema.ts.
// Sign-in is passwordless: a 6-digit email code (or Google). Signing in with a new email
// creates the account; the first-run setup then collects name, role, org, etc.
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  trustedOrigins: [frontendUrl],
  user: {
    // Dev only, so sign-up can be retested: removes the account, its sessions and the
    // workspaces it owns. Needs a fresh session (signed in within the last day).
    deleteUser: {
      enabled: process.env.NODE_ENV !== 'production',
      beforeDelete: async (user) => {
        const owned = await db
          .select({ id: schema.member.organizationId })
          .from(schema.member)
          .where(and(eq(schema.member.userId, user.id), eq(schema.member.role, 'owner')));
        if (owned.length)
          await db.delete(schema.organization).where(inArray(schema.organization.id, owned.map((o) => o.id)));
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
        void sendEmail(email, `${otp} is your MarketAtlas code`, codeEmail(otp));
      },
    }),
    organization({
      sendInvitationEmail: async ({ id, email, inviter, organization }) => {
        void sendEmail(
          email,
          `${inviter.user.name || inviter.user.email} invited you to ${organization.name} on MarketAtlas`,
          inviteEmail(inviter.user.name || inviter.user.email, organization.name, `${frontendUrl}/invite/${id}`),
        );
      },
    }),
  ],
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
