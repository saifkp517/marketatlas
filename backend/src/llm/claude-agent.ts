/**
 * One agent turn with native tool calling, through the `claude` CLI (no API key, same auth as
 * claude-cli.ts). The turn's tools are served by the in-process MCP server (mcp-http.ts) and
 * are the only tools the CLI may use: built-in tools are off (--tools ''), only this server is
 * loaded (--strict-mcp-config) and allowed (--allowedTools mcp__ma), and no user settings,
 * slash commands or saved session are involved. The CLI decides when to call a tool and when to
 * answer; a turn with no tool call is just a reply.
 *
 * AgentRunner is the seam: tests use a fake, and another transport (the Agent SDK) can replace
 * the CLI without touching callers.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopbackMcp, McpHandler } from './mcp-http';

export interface AgentTurn {
  model: string;
  system: string;
  /** The whole user side of the turn: conversation so far and the new message. */
  prompt: string;
  tools: McpHandler;
  /** Built-in CLI tools allowed beside the MCP ones, e.g. ['WebSearch']. None by default. */
  builtinTools?: string[];
  timeoutMs?: number;
  /** Aborting kills the CLI; runTurn then rejects with AgentCancelled. */
  signal?: AbortSignal;
  /** Reply text as the model writes it; null when a new model message starts (text before a
   *  tool call is not the answer, so the client starts over). */
  onText?: (delta: string | null) => void;
  /** What the model is doing between replies, e.g. "Searching the web: rsa attack". */
  onStatus?: (status: string) => void;
}

export interface AgentTurnResult {
  text: string;
  model: string;
  usage: Record<string, number>;
  costUsd?: number;
  /** Model turns inside the CLI (1 = answered without tools). */
  numTurns?: number;
}

export interface AgentRunner {
  runTurn(t: AgentTurn): Promise<AgentTurnResult>;
}

export class AgentCancelled extends Error {
  constructor() {
    super('turn cancelled');
  }
}

/** The MCP server name: tools reach the model as mcp__ma__<name>. */
export const MCP_NAME = 'ma';

let emptyDir: string | null = null;
const cwd = () => (emptyDir ??= mkdtempSync(join(tmpdir(), 'ma-agent-')));

export const cliRunner: AgentRunner = {
  async runTurn(t) {
    if (t.signal?.aborted) throw new AgentCancelled();
    const mcp = await loopbackMcp.register(t.tools);
    const timeoutMs = t.timeoutMs ?? 600_000;
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--model', t.model,
      '--system-prompt', t.system,
      '--tools', (t.builtinTools ?? []).join(','),
      '--strict-mcp-config',
      '--mcp-config', JSON.stringify({ mcpServers: { [MCP_NAME]: { type: 'http', url: mcp.url } } }),
      '--allowedTools', [`mcp__${MCP_NAME}`, ...(t.builtinTools ?? [])].join(','),
      '--permission-mode', 'dontAsk',
      '--no-session-persistence',
      '--setting-sources', '',
      '--disable-slash-commands',
      ...(t.onText ? ['--include-partial-messages'] : []),
    ];
    try {
      return await new Promise<AgentTurnResult>((resolve, reject) => {
        const p = spawn(process.env.CLAUDE_BIN || 'claude', args, {
          cwd: cwd(),
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, MCP_TOOL_TIMEOUT: String(timeoutMs) },
        });
        let buf = '';
        let err = '';
        let result: any = null;
        let cancelled = false;
        const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
        const onAbort = () => {
          cancelled = true;
          p.kill('SIGKILL');
        };
        t.signal?.addEventListener('abort', onAbort, { once: true });
        p.stdout.on('data', (d: Buffer) => {
          buf += d.toString();
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            try {
              const e = JSON.parse(line);
              if (e.type === 'result') result = e;
              else if (e.type === 'assistant' && t.onStatus) {
                for (const c of e.message?.content ?? [])
                  if (c.type === 'tool_use' && c.name === 'WebSearch')
                    t.onStatus(`Searching the web${c.input?.query ? `: ${c.input.query}` : ''}`);
              } else if (e.type === 'stream_event' && t.onText) {
                const ev = e.event;
                if (ev?.type === 'message_start') t.onText(null);
                else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') t.onText(ev.delta.text);
              }
            } catch {
              // not an event line
            }
          }
        });
        p.stderr.on('data', (d: Buffer) => (err += d.toString()));
        p.on('error', (e) => {
          clearTimeout(timer);
          reject(new Error(`claude CLI not runnable: ${e.message}`));
        });
        p.on('close', (code) => {
          clearTimeout(timer);
          t.signal?.removeEventListener('abort', onAbort);
          if (cancelled) return reject(new AgentCancelled());
          if (!result || result.is_error || typeof result.result !== 'string')
            return reject(
              new Error(`claude exited ${code}: ${String(result?.result ?? (err || 'no result (timeout?)')).slice(0, 300)}`),
            );
          const u = result.usage ?? {};
          resolve({
            text: result.result,
            model: t.model,
            usage: {
              input: u.input_tokens ?? 0,
              output: u.output_tokens ?? 0,
              cacheRead: u.cache_read_input_tokens ?? 0,
              cacheCreate: u.cache_creation_input_tokens ?? 0,
            },
            costUsd: result.total_cost_usd,
            numTurns: result.num_turns,
          });
        });
        p.stdin.end(t.prompt);
      });
    } finally {
      mcp.close();
    }
  },
};
