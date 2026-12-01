/**
 * Runs the researcher (src/research) over a list of questions against the local database and
 * prints, for each: the answer, its numbered sources, the tool trace and the checkText result,
 * then ground-truth helpers (queried straight from the tables) so a person can score:
 *   relevant evidence retrieved / events missed / incidents confused / claims unsupported /
 *   claims traceable to a URL.
 * Results of the whole run are written to scripts/out/research-<timestamp>.json (scripts/out/
 * is gitignored).
 *
 *   npx ts-node --transpile-only scripts/research-eval.ts                  # all questions
 *   npx ts-node --transpile-only scripts/research-eval.ts --only=2,4       # questions 2 and 4
 *   flags: --file=scripts/research-questions.txt  --project=<id or name>  --model=<id>  --no-truth
 *
 * Needs the same environment as the replay: DATABASE_URL (backend/.env), the embedder the stored
 * vectors came from (OPENAI_API_KEY here), and the claude CLI. The database connection is
 * opened read-only.
 */
import '../src/env';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Pool } from 'pg';
import { research, ResearchResult } from '../src/research/researcher';
import { STORY_ROOTS } from '../src/pipeline/storylines/sql';

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}`));
const val = (k: string) => arg(k)?.split('=')[1];
const FILE = val('file') ?? join(__dirname, 'research-questions.txt');
const PROJECT = val('project') ?? 'Strait of Hormuz (replay 2026-11-13..29)';
const only = val('only')?.split(',').map(Number);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  options: '-c default_transaction_read_only=on',
});
const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const day = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const hr = (t: string) => console.log(`\n${'='.repeat(100)}\n${t}\n${'='.repeat(100)}`);

// ---------------------------------------------------------------------------------------------
// Ground truth helpers: straight SQL, no tool code

const INC = `lab.label = 'incident'`;
const STORY_HEAD = `LEFT JOIN LATERAL (
  SELECT a.title, a.url, a.source FROM article a
   WHERE a.project_id = s.project_id AND a.story_id = s.id
   ORDER BY (a.duplicate_of IS NOT NULL), a.ts, a.gkg_record_id LIMIT 1) h ON true`;

/** Incident stories (roots), optionally those whose any headline matches a regex. */
async function incidentStories(pid: string, re?: string) {
  return q(
    `SELECT s.id, s.first_seen, s.last_seen, s.article_count, s.dup_count, cardinality(s.outlets) AS outlets,
            lab.reason, lab.confidence, h.title,
            ${re ? `(SELECT count(*) FROM article a WHERE a.story_id = s.id AND a.title ~* $2)::int` : '0'} AS matching
       FROM stories s JOIN story_label_current lab ON lab.story_id = s.id AND ${INC}
       ${STORY_HEAD}
      WHERE s.project_id = $1 AND s.merged_into IS NULL
        ${re ? `AND EXISTS (SELECT 1 FROM article a WHERE a.story_id = s.id AND a.title ~* $2)` : ''}
      ORDER BY s.first_seen`,
    re ? [pid, re] : [pid],
  );
}

const printStories = (rows: any[], withMatch = false) => {
  for (const r of rows)
    console.log(
      `  ${day(r.first_seen)} ${r.id.slice(0, 8)} hl=${String(r.article_count + r.dup_count).padStart(3)} out=${String(r.outlets).padStart(2)}` +
        `${withMatch ? ` match=${String(r.matching).padStart(2)}` : ''} ${String(r.reason).padEnd(18)} ${clip(r.title ?? '', 95)}`,
    );
};

async function truth(pid: string, question: string) {
  const ql = question.toLowerCase();
  const VESSEL = '\\y(tanker|tankers|vessel|vessels|ship|ships|cargo|container|freighter|bulk carrier|seafarer|sailor|crew)\\y';
  if (/vessel|ship|tanker/.test(ql) && !/seizure\/attack/.test(ql)) {
    console.log('\n[truth] incident stories (story_label_current = incident) with a vessel word in any headline, by first_seen:');
    const rows = await incidentStories(pid, VESSEL);
    printStories(rows, true);
    console.log(`  -> ${rows.length} stories; days with a first_seen: ${[...new Set(rows.map((r) => day(r.first_seen)))].join(' ')}`);
  }
  if (/rate|normal|escalat|above/.test(ql)) {
    console.log('\n[truth] storyline_day rows (n7 vs baseline_weekly, trend):');
    for (const r of await q(
      `SELECT l.title, to_char(d.day,'MM-DD') AS day, d.n7, d.n14, d.baseline_weekly, d.trend, cardinality(d.new_incident_ids) AS added
         FROM storyline_day d JOIN storyline l ON l.id = d.storyline_id
        WHERE d.project_id = $1 AND l.merged_into IS NULL ORDER BY l.title, d.day`,
      [pid],
    ))
      console.log(`  ${clip(r.title, 28).padEnd(28)} ${r.day} n7=${String(r.n7).padStart(3)} n14=${String(r.n14).padStart(3)} base=${String(r.baseline_weekly).padStart(5)} ${String(r.trend).padEnd(10)} +${r.added}`);
    console.log('\n[truth] per day: incident headlines (originals) / incident stories begun / alerts fired:');
    const days = await q(
      `WITH h AS (SELECT (a.ts AT TIME ZONE 'UTC')::date d, count(*) FILTER (WHERE l.label='incident' AND l.confidence >= 0.7) inc
                    FROM article a JOIN article_label_current l ON l.project_id=a.project_id AND l.gkg_record_id=a.gkg_record_id
                   WHERE a.project_id=$1 AND a.duplicate_of IS NULL GROUP BY 1)
       SELECT to_char(h.d,'MM-DD') d, h.inc, (SELECT count(*) FROM stories s JOIN story_label_current lab ON lab.story_id=s.id AND ${INC}
                 WHERE s.project_id=$1 AND s.merged_into IS NULL AND (s.first_seen AT TIME ZONE 'UTC')::date=h.d) began,
              coalesce(ad.fired,0) fired, coalesce(ad.suppressed,0) supp
         FROM h LEFT JOIN alert_day ad ON ad.project_id=$1 AND ad.day=h.d ORDER BY h.d`,
      [pid],
    );
    console.log('  ' + days.map((r) => `${r.d}:${r.inc}/${r.began}/${r.fired}`).join('  '));
  }
  if (/actor|state|navy|navies|group/.test(ql)) {
    console.log('\n[truth] orgs by incident stories (stories.orgs, raw GDELT):');
    const rows = await q(
      `SELECT e, count(*)::int n, count(*) FILTER (WHERE ${INC})::int inc
         FROM stories s CROSS JOIN LATERAL unnest(s.orgs) e LEFT JOIN story_label_current lab ON lab.story_id = s.id
        WHERE s.project_id = $1 AND s.merged_into IS NULL GROUP BY e ORDER BY inc DESC, n DESC LIMIT 25`,
      [pid],
    );
    console.log('  ' + rows.map((r) => `${r.e}=${r.inc}/${r.n}`).join(' | '));
    console.log('\n[truth] incident-story counts by actor word in the headline (any headline of the story):');
    for (const w of ['IRGC|Revolutionary Guard', 'Iranian? (navy|army)|Iran.s (navy|army)', 'U\\.?S\\.? (navy|forces|military|aircraft|carrier)|CENTCOM|Pentagon', 'Houthi', 'Saudi', 'Israel', 'Qatar', 'Oman', 'UAE|Emirat', 'Bahrain', 'Kuwait', 'Pakistan', 'India', 'China|Chinese', 'Russia']) {
      const [r] = await q(
        `SELECT count(*)::int n FROM stories s JOIN story_label_current lab ON lab.story_id = s.id AND ${INC}
          WHERE s.project_id = $1 AND s.merged_into IS NULL AND EXISTS (SELECT 1 FROM article a WHERE a.story_id = s.id AND a.title ~* $2)`,
        [pid, w],
      );
      console.log(`  ${w.padEnd(52)} ${r.n}`);
    }
  }
  if (/seizure|one event|several|timeline/.test(ql)) {
    console.log('\n[truth] incident stories with seiz/detain/captur/board/impound in any headline:');
    printStories(await incidentStories(pid, 'seiz|detain|captur|boarded|impound|hijack'), true);
    console.log('\n[truth] incident stories with "tanker" in any headline (count by first_seen day):');
    const rows = await incidentStories(pid, '\\ytankers?\\y');
    const byDay = new Map<string, number>();
    for (const r of rows) byDay.set(day(r.first_seen), (byDay.get(day(r.first_seen)) ?? 0) + 1);
    console.log('  ' + [...byDay].map(([d, n]) => `${d.slice(5)}:${n}`).join(' '));
    console.log(`  (${rows.length} stories; biggest by size:)`);
    printStories([...rows].sort((a, b) => b.article_count + b.dup_count - (a.article_count + a.dup_count)).slice(0, 8), true);
  }
  if (/alert/.test(ql)) {
    console.log('\n[truth] alert_day entries per day by scope (project = no story) and outcome; project fired: max observed / mean expected per slice:');
    for (const r of await q(
      `SELECT to_char(ad.day,'MM-DD') d, (x->>'storyId') IS NULL AS project, x->>'outcome' o, count(*)::int n,
              max((ba.facts#>>'{spike,observed}')::float) spike_obs, avg((ba.facts#>>'{spike,expected}')::float) spike_exp,
              max((ba.facts#>>'{building,observed}')::float) bld_obs
         FROM alert_day ad CROSS JOIN LATERAL jsonb_array_elements(ad.alerts) x
         LEFT JOIN burst_alert ba ON ba.id = (x->>'id')::uuid
        WHERE ad.project_id = $1 GROUP BY 1,2,3 ORDER BY 1,2,3`,
      [pid],
    ))
      console.log(`  ${r.d} ${r.project ? 'project' : 'story  '} ${String(r.o).padEnd(10)} n=${String(r.n).padStart(2)}` +
        (r.spike_obs != null ? ` spike max obs=${r.spike_obs} mean exp=${Number(r.spike_exp).toFixed(1)}` : '') + (r.bld_obs != null ? ` building max obs=${r.bld_obs}` : ''));
    const [t] = await q(`SELECT count(*)::int n, count(story_id)::int story_scope FROM burst_alert WHERE project_id = $1`, [pid]);
    console.log(`  burst_alert rows: ${t.n}, of which story-scope: ${t.story_scope}`);
    console.log('\n[truth] story-scope alert_day entries (fired first), story label, and whether the story began that day:');
    const rows = await q(
      `WITH RECURSIVE ${STORY_ROOTS}, e AS (
         SELECT ad.day, x->>'outcome' outcome, x->>'reason' reason, (x->>'storyId')::uuid sid, x->>'sliceTs' ts
           FROM alert_day ad CROSS JOIN LATERAL jsonb_array_elements(ad.alerts) x WHERE ad.project_id = $1)
       SELECT to_char(e.day,'MM-DD') d, e.outcome, e.reason, count(*)::int slices, min(e.ts) first_ts, r.root, s.first_seen,
              lab.label, lab.confidence, h.title
         FROM e JOIN story_root r ON r.id = e.sid JOIN stories s ON s.id = r.root
         LEFT JOIN story_label_current lab ON lab.story_id = s.id
         ${STORY_HEAD}
        GROUP BY e.day, e.outcome, e.reason, r.root, s.first_seen, lab.label, lab.confidence, h.title
        ORDER BY e.day, (e.outcome = 'fired') DESC, min(e.ts)`,
      [pid],
    );
    for (const r of rows)
      console.log(
        `  ${r.d} ${String(r.outcome).padEnd(10)} ${String(r.reason ?? '').padEnd(15)} slices=${String(r.slices).padStart(2)} story=${r.root.slice(0, 8)} began=${day(r.first_seen).slice(5)} ` +
          `${r.label}${r.confidence != null ? '@' + Number(r.confidence).toFixed(2) : ''} ${clip(r.title ?? '', 70)}`,
      );
  }
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const questions = readFileSync(FILE, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const [proj] = await q(
    `SELECT id, name FROM project WHERE (id::text = $1 OR name = $1) AND archived_at IS NULL LIMIT 1`,
    [PROJECT],
  );
  if (!proj) throw new Error(`project not found: ${PROJECT}`);
  const pid: string = proj.id;
  console.log(`project ${proj.name} (${pid}); ${questions.length} questions from ${FILE}`);

  const out: { question: string; result?: ResearchResult; error?: string; seconds: number }[] = [];
  for (const [i, question] of questions.entries()) {
    if (only && !only.includes(i + 1)) continue;
    hr(`Q${i + 1}: ${question}`);
    const t0 = Date.now();
    try {
      const result = await research({ pool, projectId: pid }, question, {
        model: val('model'),
        onStep: (s) => {
          const what =
            s.kind === 'tools'
              ? s.calls!.map((c) => `${c.tool}(${clip(JSON.stringify(c.args), 70)})${c.error ? ' ERROR ' + c.error : ''}`).join('; ')
              : (s.note ?? '');
          console.error(`  step ${s.step} ${s.kind}: ${what}`);
        },
      });
      const seconds = Math.round((Date.now() - t0) / 1000);
      out.push({ question, result, seconds });
      console.log(`\nANSWER${result.answered ? '' : ' (none: step limit)'}:\n${result.answer}`);
      console.log(`\nGAPS (model, unchecked): ${result.gaps}`);
      console.log(`\nSOURCES (${result.sources.length} cited of ${result.seen} shown):`);
      for (const s of result.sources)
        console.log(`  [${s.n}] ${s.date} ${s.story ?? '-'} ${s.outlet} | ${clip(s.title, 90)}\n      ${s.url}`);
      console.log(`\nCHECK: numbersOk=${result.check.numbersOk} linksOk=${result.check.linksOk} cited=${result.check.cited.length}` +
        (result.check.problems.length ? `\n  problems:\n${result.check.problems.map((p) => '   - ' + p).join('\n')}` : ''));
      console.log(`\nTRACE (${result.steps} steps, ${result.modelCalls} model calls, ${seconds}s):`);
      for (const t of result.trace)
        if (t.kind === 'tools')
          for (const c of t.calls!)
            console.log(`  ${t.step}. ${c.tool} ${JSON.stringify(c.args)} -> ${c.error ? 'ERROR ' + c.error : `${c.chars} chars${c.truncated ? ' (cut)' : ''}`} ${c.ms}ms`);
        else console.log(`  ${t.step}. ${t.kind} ${t.note ?? ''}`);
      const names = Object.entries(result.storyNames);
      if (names.length) console.log(`\nSTORY NAMES: ${names.map(([a, id]) => `${a}=${id.slice(0, 8)}`).join(' ')}`);
    } catch (e) {
      out.push({ question, error: (e as Error).message, seconds: Math.round((Date.now() - t0) / 1000) });
      console.log(`FAILED: ${(e as Error).message}`);
    }
    if (!arg('no-truth')) await truth(pid, question);
  }

  const file = join(__dirname, 'out', `research-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ project: pid, at: new Date().toISOString(), results: out }, null, 1));
  console.log(`\nwrote ${file}`);
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
