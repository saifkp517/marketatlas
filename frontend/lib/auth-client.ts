import { createAuthClient } from "better-auth/react";
import {
  emailOTPClient,
  inferAdditionalFields,
  organizationClient,
} from "better-auth/client/plugins";

// Talks to the Nest API, which mounts Better Auth at /api/auth.
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
  fetchOptions: { credentials: "include" },
  plugins: [
    emailOTPClient(),
    organizationClient(),
    // Mirrors user.additionalFields in source/src/auth/auth.ts.
    inferAdditionalFields({ user: { role: { type: "string", required: false } } }),
  ],
});

export const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

// A user who hasn't picked a role hasn't finished first-run setup.
export const needsSetup = (user: { role?: string | null }) => !user.role;
