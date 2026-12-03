/**
 * Chat with MarketAtlas in the terminal. The steward (a fast model) answers every message and
 * hands heavy research to the chef (a stronger model) in the background; you keep chatting and
 * are told the moment a report is ready. Sessions, messages and jobs are saved (chat_session,
 * chat_message, research_job), so a conversation can be resumed.
 *
 *   npx ts-node --transpile-only scripts/research-chat.ts
 *   flags: --project=<id or name>  --session=<id>  --trace (print every tool call)
 *          --steward-model=<id>  --chef-model=<id>
 *   commands: /jobs  /cancel [job id]  /sources  /sessions  /resume <id>  /new  /exit
 *   Ctrl-C while the steward is answering cancels that answer; at the prompt it exits.
 */
import '../src/env';
import { createInterface } from 'node:readline';
import { Pool } from 'pg';
import { Kitchen, KITCHEN_CONFIG } from '../src/agent/kitchen';
import { listJobs, listSessions, loadMessages, recoverJobs, SessionRegistries } from '../src/agent/sessions';
import { SessionBusy, Steward } from '../src/agent/steward';
import type { TurnResult } from '../src/agent/turn';
import { AgentCancelled } from '../src/llm/claude-agent';

const val = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const PROJECT = val('project') ?? 'Strait of Hormuz (replay 2026-11-13..29)';
const TRACE = process.argv.includes('--trace');
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const short = (id: string) => id.slice(0, 8);

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const { rows } = await pool.query(
    `SELECT id, name FROM project WHERE (id::text = $1 OR name = $1) AND archived_at IS NULL LIMIT 1`,
    [PROJECT],
  );
  if (!rows[0]) throw new Error(`project not found: ${PROJECT}`);
  const projectId: string = rows[0].id;
  const recovered = await recoverJobs(pool);

  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: bold('you › ') });
  /** Prints a line above the prompt without losing what the user is typing. */
  const notice = (s: string) => {
    process.stdout.write('\r\x1b[K' + s + '\n');
    if (!turning) rl.prompt(true);
  };

  const tools = { pool, projectId };
  const regs = new SessionRegistries(pool);
  const kitchen = new Kitchen(pool, tools, regs, {
    model: val('chef-model'),
    onFinished: (j) =>
      notice(
        j.status === 'done'
          ? bold(`🍳 research ready: "${clip(j.question, 70)}"`) + dim(` (job ${short(j.id)}; ask to see it)`)
          : bold(`⚠ research failed: "${clip(j.question, 70)}"`) + dim(` ${j.error ?? ''}`),
      ),
    onCall: (id, c) => {
      if (TRACE) notice(dim(`  [chef ${short(id)}] ${c.tool}(${clip(JSON.stringify(c.args), 300)})${c.error ? ' ✗ ' + c.error : ''}`));
    },
  });
  const steward = new Steward(pool, tools, regs, kitchen, { model: val('steward-model') });

  let sessionId = val('session') ?? (await steward.newSession()).id;
  let last: TurnResult | null = null;
  let turning: AbortController | null = null;

  console.log(`${bold('MarketAtlas')} · ${rows[0].name} · session ${short(sessionId)}`);
  console.log(dim(`Chat freely; big questions go to the researcher (${KITCHEN_CONFIG.model}) in the background.`));
  console.log(dim('/jobs /cancel [id] /sources /sessions /resume <id> /new /exit'));
  if (recovered) console.log(dim(`(${recovered} research jobs from an earlier run were marked failed)`));
  console.log();

  const findJob = async (prefix?: string) => {
    const jobs = await listJobs(pool, sessionId);
    if (prefix) return jobs.find((j) => j.id.startsWith(prefix));
    return [...jobs].reverse().find((j) => j.status === 'queued' || j.status === 'running');
  };

  async function command(line: string): Promise<boolean> {
    const [cmd, arg] = line.split(/\s+/, 2);
    switch (cmd) {
      case '/exit':
      case '/quit':
        return false;
      case '/new':
        sessionId = (await steward.newSession()).id;
        last = null;
        console.log(dim(`new session ${short(sessionId)}\n`));
        return true;
      case '/sessions':
        for (const s of await listSessions(pool, projectId))
          console.log(`${short(s.id)}  ${s.updatedAt.slice(0, 16)}  ${s.title ?? dim('(empty)')}`);
        console.log();
        return true;
      case '/resume': {
        const s = (await listSessions(pool, projectId)).find((x) => x.id.startsWith(arg ?? '-'));
        if (!s) {
          console.log(dim('no such session\n'));
          return true;
        }
        sessionId = s.id;
        last = null;
        for (const m of await loadMessages(pool, s.id, 6))
          console.log(`${m.role === 'user' ? bold('you › ') : bold('atlas › ')}${clip(m.text, 300)}`);
        console.log(dim(`resumed ${short(s.id)}\n`));
        return true;
      }
      case '/jobs': {
        const jobs = await listJobs(pool, sessionId);
        if (!jobs.length) console.log(dim('no research jobs'));
        for (const j of jobs) console.log(`${short(j.id)}  ${j.status.padEnd(9)}  ${clip(j.question, 80)}`);
        console.log();
        return true;
      }
      case '/cancel': {
        const j = await findJob(arg);
        if (!j) console.log(dim('no running research job\n'));
        else
          console.log(
            dim((await kitchen.cancel(sessionId, j.id)) ? `cancelled ${short(j.id)}\n` : `${short(j.id)} had already ended\n`),
          );
        return true;
      }
      case '/sources':
        if (!last?.sources.length) console.log(dim('no sources in the last answer'));
        else for (const s of last.sources) console.log(`[${s.n}] ${s.date} ${s.outlet ?? ''} | ${s.title}\n    ${s.url}`);
        console.log();
        return true;
      default:
        console.log(dim('unknown command\n'));
        return true;
    }
  }

  async function say(message: string) {
    const t0 = Date.now();
    turning = new AbortController();
    try {
      const r = await steward.send(sessionId, message, {
        signal: turning.signal,
        onCall: (c) => {
          const what = `${c.tool}(${clip(JSON.stringify(c.args), TRACE ? 300 : 60)})`;
          process.stdout.write(dim(`  … ${what}${c.error ? ' ✗ ' + clip(c.error, 80) : ''}\n`));
        },
      });
      last = r;
      console.log(`\n${bold('atlas ›')} ${r.text}`);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      const check = r.check.checked
        ? r.check.ok
          ? `✓ ${r.sources.length} sources`
          : `✗ check: ${r.check.problems.join(' | ')}`
        : 'chat';
      console.log(dim(`\n${check} · ${secs}s · $${r.costUsd.toFixed(3)}\n`));
    } catch (e) {
      if (e instanceof AgentCancelled) console.log(dim('\n(answer cancelled)\n'));
      else if (e instanceof SessionBusy) console.log(dim(`\n${e.message}\n`));
      else console.log(`\nerror: ${(e as Error).message}\n`);
    } finally {
      turning = null;
    }
  }

  let chain = Promise.resolve(true);
  rl.on('SIGINT', () => {
    if (turning) turning.abort();
    else rl.close();
  });
  rl.on('line', (input) => {
    const line = input.trim();
    chain = chain.then(async (go) => {
      if (!go) return false;
      if (!line) return true;
      const keep = line.startsWith('/') ? await command(line) : (await say(line), true);
      if (keep) rl.prompt();
      else rl.close();
      return keep;
    });
  });
  rl.on('close', async () => {
    await kitchen.shutdown();
    await pool.end();
    process.exit(0);
  });
  rl.prompt();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
