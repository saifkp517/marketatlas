/**
 * A minimal MCP server (streamable HTTP, JSON responses only) on 127.0.0.1, so a `claude -p`
 * process can call tools that run in this process. Each agent turn registers its tools under a
 * random token and gets a URL /mcp/<token>; the token is dropped when the turn ends, so a turn
 * can only reach its own tools. It answers initialize, tools/list and tools/call; notifications
 * get 202, the optional GET event stream gets 405, anything else "method not found".
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpHandler {
  tools: McpTool[];
  call(
    name: string,
    args: unknown,
  ): Promise<{ text: string; isError: boolean }>;
}

const MAX_BODY = 1_000_000;

export class LoopbackMcp {
  private server: http.Server | null = null;
  private starting: Promise<number> | null = null;
  private handlers = new Map<string, McpHandler>();

  /** Starts the server once (on a free port) and returns the port. */
  start(): Promise<number> {
    if (!this.starting) {
      this.starting = new Promise((resolve, reject) => {
        const s = http.createServer((req, res) => void this.handle(req, res));
        s.on('error', reject);
        s.listen(0, '127.0.0.1', () => {
          this.server = s;
          s.unref(); // never keeps a script alive on its own
          resolve((s.address() as AddressInfo).port);
        });
      });
    }
    return this.starting;
  }

  /** Registers a turn's tools; returns the URL for --mcp-config and a function that removes them. */
  async register(h: McpHandler): Promise<{ url: string; close: () => void }> {
    const port = await this.start();
    const token = randomBytes(16).toString('hex');
    this.handlers.set(token, h);
    return {
      url: `http://127.0.0.1:${port}/mcp/${token}`,
      close: () => this.handlers.delete(token),
    };
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.starting = null;
    this.handlers.clear();
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const m = /^\/mcp\/([0-9a-f]{32})$/.exec(req.url ?? '');
    const h = m ? this.handlers.get(m[1]) : undefined;
    if (!h) return void res.writeHead(404).end();
    if (req.method !== 'POST')
      return void res.writeHead(405, { allow: 'POST' }).end();

    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY) return void res.writeHead(413).end();
    }
    let msg: any;
    try {
      msg = JSON.parse(body);
    } catch {
      return void reply(res, 400, rpcError(null, -32700, 'parse error'));
    }
    const r = await mcpRpc(h, msg);
    if (r.body === undefined) return void res.writeHead(r.status).end();
    reply(res, r.status, r.body);
  }
}

/**
 * One JSON-RPC message of the MCP protocol against a handler: the status and body to send back
 * (no body for a notification). Shared by the loopback server and the workspace MCP endpoint.
 */
export async function mcpRpc(
  h: McpHandler,
  msg: any,
): Promise<{ status: number; body?: unknown }> {
  if (Array.isArray(msg))
    return {
      status: 400,
      body: rpcError(null, -32600, 'batches not supported'),
    };
  if (msg?.id === undefined || msg?.id === null) return { status: 202 }; // notification
  const ok = (result: unknown) => ({
    status: 200,
    body: { jsonrpc: '2.0', id: msg.id, result },
  });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'marketatlas', version: '1' },
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({
        tools: h.tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      });
    case 'tools/call': {
      const r = await h.call(
        String(msg.params?.name ?? ''),
        msg.params?.arguments ?? {},
      );
      return ok({
        content: [{ type: 'text', text: r.text }],
        isError: r.isError,
      });
    }
    default:
      return {
        status: 200,
        body: rpcError(msg.id, -32601, `method not found: ${msg.method}`),
      };
  }
}

const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

function reply(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The process-wide server. */
export const loopbackMcp = new LoopbackMcp();
