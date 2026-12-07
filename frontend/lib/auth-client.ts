import { createAuthClient } from "better-auth/react";
import {
  emailOTPClient,
  inferAdditionalFields,
  organizationClient,
} from "better-auth/client/plugins";
import { ac, roles } from "./permissions";

// Talks to the Nest API, which mounts Better Auth at /api/auth.
export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000",
  fetchOptions: { credentials: "include" },
  plugins: [
    emailOTPClient(),
    organizationClient({ ac, roles }),
    // Mirrors user.additionalFields in backend/src/auth/auth.ts.
    inferAdditionalFields({ user: { role: { type: "string", required: false } } }),
  ],
});

export const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

// A user who hasn't picked a role hasn't finished first-run setup.
export const needsSetup = (user: { role?: string | null }) => !user.role;

// Where to go after sign-in. Only same-site paths, so ?next= can't send people off-site.
export const safeNext = (next: string | null | undefined) =>
  next && next.startsWith("/") && !next.startsWith("//") ? next : "/";

export const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

// Workspace roles a person can be invited as. Owner is never handed out by invite.
export const INVITE_ROLES = [
  { value: "admin", label: "Admin", hint: "Manages people and settings" },
  { value: "member", label: "Member", hint: "Creates and edits projects" },
  { value: "viewer", label: "Viewer", hint: "Reads, can't change anything" },
] as const;
export type InviteRole = (typeof INVITE_ROLES)[number]["value"];
export const roleLabel = (role: string) => role.charAt(0).toUpperCase() + role.slice(1);

// On a shared-project page (/share/:token) the project's workspace routes are read through the
// link instead: /api/workspaces/:org/projects/:id/... becomes /api/shares/:token/project/...
let rewrite: ((path: string) => string) | null = null;
export function setApiRewrite(f: ((path: string) => string) | null) {
  rewrite = f;
}

// JSON calls to our own Nest routes (not Better Auth). Errors come back as { message }.
export async function api<T>(path: string, init?: { method?: string; body?: unknown }) {
  try {
    const res = await fetch(`${apiUrl}${rewrite ? rewrite(path) : path}`, {
      method: init?.method ?? "GET",
      credentials: "include",
      headers: init?.body ? { "content-type": "application/json" } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    const body = await res.json().catch(() => null);
    return res.ok
      ? { data: body as T, error: null }
      : {
          data: null,
          error: {
            message: (body as { message?: string } | null)?.message ?? "That didn't work. Try again.",
            status: res.status,
            body: body as Record<string, unknown> | null,
          },
        };
  } catch {
    return { data: null, error: { message: "Can't reach the server. Try again.", status: 0, body: null } };
  }
}
