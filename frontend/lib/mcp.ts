import { api, apiUrl } from "@/lib/auth-client";

// Shapes of the project's MCP access routes (backend/src/projects/mcp.controller.ts).

export type McpToken = {
  id: string;
  name: string;
  /** First characters of the token, to tell tokens apart. */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

const base = (orgId: string, projectId: string) => `/api/workspaces/${orgId}/projects/${projectId}/mcp`;

/** The address an outside MCP client connects to. */
export const mcpUrl = (orgId: string, projectId: string) => `${apiUrl}${base(orgId, projectId)}`;

export const listTokens = (orgId: string, projectId: string) => api<McpToken[]>(`${base(orgId, projectId)}/tokens`);

/** The token itself is in this response only. */
export const createToken = (orgId: string, projectId: string, name: string) =>
  api<McpToken & { token: string }>(`${base(orgId, projectId)}/tokens`, { method: "POST", body: { name } });

export const revokeToken = (orgId: string, projectId: string, id: string) =>
  api(`${base(orgId, projectId)}/tokens/${id}`, { method: "DELETE" });

export type ClientId = "claude-code" | "claude-desktop" | "cursor" | "generic";

export const CLIENTS: { id: ClientId; label: string; where: string }[] = [
  { id: "claude-code", label: "Claude Code", where: "Run in a terminal" },
  { id: "claude-desktop", label: "Claude Desktop", where: "claude_desktop_config.json (Settings, Developer, Edit config)" },
  { id: "cursor", label: "Cursor", where: ".cursor/mcp.json in the project, or ~/.cursor/mcp.json" },
  { id: "generic", label: "Other", where: "Any client that takes a streamable HTTP server with headers" },
];

/** Copy-paste setup for one client. `token` is the real token just created, or a placeholder. */
export function snippet(client: ClientId, url: string, token: string): string {
  const json = (o: unknown) => JSON.stringify(o, null, 2);
  switch (client) {
    case "claude-code":
      return `claude mcp add --transport http marketatlas ${url} \\\n  --header "Authorization: Bearer ${token}"`;
    case "claude-desktop": {
      // Desktop's config file starts local programs; mcp-remote bridges one to the HTTP server.
      // The header goes through env so the space in "Bearer <token>" survives on every OS.
      const remote = !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url) && url.startsWith("http:");
      return json({
        mcpServers: {
          marketatlas: {
            command: "npx",
            args: ["-y", "mcp-remote", url, "--header", "Authorization:${MARKETATLAS_AUTH}", ...(remote ? ["--allow-http"] : [])],
            env: { MARKETATLAS_AUTH: `Bearer ${token}` },
          },
        },
      });
    }
    case "cursor":
      return json({ mcpServers: { marketatlas: { url, headers: { Authorization: `Bearer ${token}` } } } });
    case "generic":
      return json({ mcpServers: { marketatlas: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } });
  }
}

/** "just now", "5 min ago", "3 h ago", "2 d ago", then the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toISOString().slice(0, 10);
}
