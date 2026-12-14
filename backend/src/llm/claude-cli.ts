/**
 * Normal-LLM calls in development go through the `claude` CLI (print mode), not an API key;
 * in production (NODE_ENV=production) runClaude sends them to the Anthropic API instead (anthropic-api.ts).
 * One call = one `claude -p` process; the prompt goes on stdin, no tools unless asked for.
 * CLAUDE_BIN overrides the binary path.
 */
import { spawn } from 'node:child_process';
import { runClaudeApi } from './anthropic-api';
import { isProduction } from './backend';

export interface ClaudeCall {
  model: string;
  system: string;
  prompt: string;
  timeoutMs?: number;
  /** Built-in CLI tools this call may use without asking, e.g. ['WebSearch']. None by default. */
  tools?: string[];
  /** Kills the CLI; the call then rejects with ClaudeCancelled. */
  signal?: AbortSignal;
}

export class ClaudeCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export interface ClaudeReply {
  text: string;
  model: string;
  /** Token counts the CLI reported for this call (input, output, cacheRead, cacheCreate). */
  usage?: Record<string, number>;
}

/** One call through the configured transport (llm/backend.ts): the API in prod, the CLI in dev. */
export function runClaude(c: ClaudeCall): Promise<ClaudeReply> {
  return isProduction() ? runClaudeApi(c) : runClaudeCli(c);
}

export function runClaudeCli(c: ClaudeCall): Promise<ClaudeReply> {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--model',
    c.model,
    '--system-prompt',
    c.system,
    '--tools',
    (c.tools ?? []).join(','),
    ...(c.tools?.length
      ? ['--allowedTools', c.tools.join(','), '--permission-mode', 'dontAsk']
      : []),
  ];
  return new Promise((resolve, reject) => {
    if (c.signal?.aborted) return reject(new ClaudeCancelled());
    const p = spawn(process.env.CLAUDE_BIN || 'claude', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), c.timeoutMs ?? 120_000);
    const onAbort = () => p.kill('SIGKILL');
    c.signal?.addEventListener('abort', onAbort, { once: true });
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.stderr.on('data', (d: Buffer) => (err += d.toString()));
    p.on('error', (e) => {
      clearTimeout(t);
      reject(new Error(`claude CLI not runnable: ${e.message}`));
    });
    p.on('close', (code) => {
      clearTimeout(t);
      c.signal?.removeEventListener('abort', onAbort);
      if (c.signal?.aborted) return reject(new ClaudeCancelled());
      try {
        const j = JSON.parse(out) as {
          result?: string;
          is_error?: boolean;
          usage?: Record<string, number>;
        };
        if (code !== 0 || j.is_error || typeof j.result !== 'string')
          return reject(
            new Error(
              `claude exited ${code}: ${(j.result ?? err).slice(0, 300)}`,
            ),
          );
        const u = j.usage ?? {};
        resolve({
          text: j.result,
          model: c.model,
          usage: {
            input: u.input_tokens ?? 0,
            output: u.output_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            cacheCreate: u.cache_creation_input_tokens ?? 0,
          },
        });
      } catch {
        reject(
          new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`),
        );
      }
    });
    p.stdin.end(c.prompt);
  });
}
