import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { organization } from 'better-auth/plugins';
import { db, schema } from '../db/client';
import { linkEmail, sendEmail } from './email';

const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';

// Better Auth config. Its tables live in src/db/auth-schema.ts, generated with:
//   npx auth generate --config src/auth/auth.ts --output src/db/auth-schema.ts
export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  trustedOrigins: [frontendUrl],
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    sendResetPassword: async ({ user, url }) => {
      void sendEmail(
        user.email,
        'Reset your MarketAtlas password',
        linkEmail('Click to reset your password:', url),
      );
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      void sendEmail(
        user.email,
        'Verify your MarketAtlas email',
        linkEmail('Click to verify your email:', url),
      );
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
  plugins: [organization()],
  databaseHooks: {
    user: {
      create: {
        // Every user gets a personal organization on sign-up.
        after: async (user) => {
          await auth.api.createOrganization({
            body: {
              name: `${user.name || user.email}'s workspace`,
              slug: `personal-${user.id}`.toLowerCase(),
              userId: user.id,
            },
          });
        },
      },
    },
  },
});
