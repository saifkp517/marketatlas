/**
 * Chat with the researcher in the terminal: type a question, get an answer whose sentences cite
 * numbered headlines, then ask follow-ups (the last few turns are passed along as context).
 *
 *   npx ts-node --transpile-only scripts/research-chat.ts
 *   flags: --project=<id or name>  --model=<id>  --trace (print every tool call)
 *   commands: /sources (URLs of the last answer)  /new (forget the conversation)  /exit
 *
 * Same environment as research-eval.ts; the database connection is read-only.
 */
import '../src/env';
import { createInterface } from 'node:readline/promises';
import { Pool } from 'pg';
import { research, ResearchResult } from '../src/research/researcher';

const val = (k: string) => process.argv.find((a) => a.startsWith(`--${k}`))?.split('=')[1];
const PROJECT = val('project') ?? 'Strait of Hormuz (replay 2026-11-13..29)';
const TRACE = process.argv.includes('--trace');
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function main() {
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    options: '-c default_transaction_read_only=on',
  });
  const { rows } = await pool.query(
    `SELECT id, name FROM project WHERE (id::text = $1 OR name = $1) AND archived_at IS NULL LIMIT 1`,
    [PROJECT],
  );
  if (!rows[0]) throw new Error(`project not found: ${PROJECT}`);
  const projectId: string = rows[0].id;

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const history: { question: string; answer: string }[] = [];
  let last: ResearchResult | null = null;
  console.log(`${bold('MarketAtlas researcher')} · ${rows[0].name}`);
  console.log(dim('Ask anything about this dataset. /sources lists URLs, /new starts over, /exit quits.\n'));

  for (;;) {
    let question: string;
    try {
      question = (await rl.question(bold('you › '))).trim();
    } catch {
      break; // stdin closed
    }
    if (!question) continue;
    if (question === '/exit' || question === '/quit') break;
    if (question === '/new') {
      history.length = 0;
      last = null;
      console.log(dim('conversation cleared\n'));
      continue;
    }
    if (question === '/sources') {
      if (!last) console.log(dim('no answer yet\n'));
      else for (const s of last.sources) console.log(`[${s.n}] ${s.date} ${s.outlet ?? ''} | ${s.title}\n    ${s.url}`);
      console.log();
      continue;
    }

    const t0 = Date.now();
    try {
      const r = await research({ pool, projectId }, question, {
        model: val('model'),
        history,
        onStep: (s) => {
          const what =
            s.kind === 'tools'
              ? s.calls!.map((c) => `${c.tool}(${clip(JSON.stringify(c.args), TRACE ? 400 : 60)})`).join('; ')
              : (s.note ?? '');
          process.stdout.write(dim(`  … ${s.kind}: ${what}\n`));
        },
      });
      last = r;
      const secs = Math.round((Date.now() - t0) / 1000);
      console.log(`\n${bold('researcher ›')}\n${r.answer || '(no answer within the step limit)'}`);
      if (r.gaps) console.log(`\n${dim('Not shown by the data: ' + r.gaps)}`);
      console.log('\n' + dim('Sources:'));
      for (const s of r.sources) console.log(dim(`  [${s.n}] ${s.date} ${s.outlet ?? ''} · ${clip(s.title, 90)}\n       ${s.url}`));
      const ok = r.check.numbersOk && r.check.linksOk && r.check.coverageOk !== false;
      console.log(
        dim(`\n${ok ? '✓ checks pass' : '✗ checks failed: ' + r.check.problems.join(' | ')} · ${r.sources.length} sources · ${secs}s\n`),
      );
      if (r.answer) history.push({ question, answer: r.answer });
    } catch (e) {
      console.log(`\nerror: ${(e as Error).message}\n`);
    }
  }
  rl.close();
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
