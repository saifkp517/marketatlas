import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";

// Talks to the Nest API, which mounts Better Auth at /api/auth.
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
  fetchOptions: { credentials: "include" },
  plugins: [organizationClient()],
});
