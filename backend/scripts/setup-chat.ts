/**
 * Talk to the project setup agent in the terminal. Describe what you're curious about; it asks,
 * searches current news, and builds a project. When it's ready you see a summary and answer y/n:
 * "y" saves it as a DRAFT project (nothing is fetched until you launch it in the app's editor).
 *
 *   npx ts-node --transpile-only scripts/setup-chat.ts
 *   flags: --org=<workspace id> (default: first workspace)  --model=<id>  --trace (show tool calls)
 *   commands: /draft (show the draft so far)  /exit
 */
import '../src/env';
import { createInterface } from 'node:readline/promises';
import { Pool } from 'pg';
import { newSetup, setupTurn } from '../src/setup/agent';
import { checkDraft, summary, toConfig } from '../src/setup/draft';

const val = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
const TRACE = process.argv.includes('--trace');
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const state = newSetup();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(bold('MarketAtlas project setup'));
  console.log(dim('Tell me what you want to keep an eye on. /draft shows the project so far, /exit quits.\n'));

  for (;;) {
    let text: string;
    try {
      text = (await rl.question(bold('you › '))).trim();
    } catch {
      break;
    }
    if (!text) continue;
    if (text === '/exit' || text === '/quit') break;
    if (text === '/draft') {
      console.log(await summary(state.draft));
      const p = await checkDraft(state.draft);
      if (p.length) console.log(dim('\nStill missing: ' + p.join('; ')));
      console.log();
      continue;
    }

    const t0 = Date.now();
    try {
      const r = await setupTurn(state, text, {
        model: val('model'),
        onStep: (s) => {
          if (s.kind === 'tools')
            for (const c of s.calls!)
              process.stdout.write(
                dim(`  … ${c.tool}(${clip(JSON.stringify(c.args), TRACE ? 600 : 70)})${c.error ? ' ✗ ' + c.error : ''}\n`),
              );
          else if (s.kind !== 'reply') process.stdout.write(dim(`  … ${s.kind}: ${clip(s.note ?? '', 200)}\n`));
        },
      });
      console.log(`\n${bold('guide ›')} ${r.reply}`);
      console.log(dim(`(${Math.round((Date.now() - t0) / 1000)}s)\n`));

      if (r.ready) {
        console.log(bold('— Project summary —'));
        console.log(await summary(state.draft) + '\n');
        const ok = (await rl.question(bold('Create this project as a draft? (y/n) › '))).trim().toLowerCase();
        if (ok === 'y' || ok === 'yes') {
          const id = await save(pool, state.draft);
          console.log(`\nSaved draft project ${id}. Open it in the app to review the map and launch it.\n`);
          break;
        }
        console.log(dim('Not created. Tell the guide what to change.\n'));
        state.turns.push({ role: 'user', text: '(I did not approve it yet.)' });
      }
    } catch (e) {
      console.log(`\n${dim('error: ' + (e as Error).message)}\n`);
    }
  }
  rl.close();
  await pool.end();
}

async function save(pool: Pool, d: Parameters<typeof toConfig>[0]): Promise<string> {
  const problems = await checkDraft(d);
  if (problems.length) throw new Error(`draft not valid: ${problems.join('; ')}`);
  const org =
    val('org') ??
    (await pool.query<{ id: string }>(`SELECT id FROM organization ORDER BY created_at LIMIT 1`)).rows[0]?.id;
  if (!org) throw new Error('no workspace found; pass --org=<id>');
  const c = toConfig(d);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO project (organization_id, name, description, draft) VALUES ($1, $2, $3, $4) RETURNING id`,
    [org, d.name, d.description || null, JSON.stringify({ zones: c.zones, markets: c.markets, backfillDays: d.backfillDays })],
  );
  return rows[0].id;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
