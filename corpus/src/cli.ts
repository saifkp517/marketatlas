#!/usr/bin/env node
/**
 * corpus: command line for the GDELT headline corpus. Run `corpus --help`.
 * Exit codes: 0 ok | 1 failed (database, GDELT, files that errored) | 2 bad usage or settings |
 * 3 an ingest/embed run stopped early because memory stayed over the limit (retry later).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { Pool } from 'pg';
import {
  ConfigError,
  intSetting,
  loadConfig,
  MAX_CORPUS_DAYS,
  requireDatabaseUrl,
  searchSettings,
} from './config.ts';
import type { Config } from './config.ts';
import type { RunCtx } from './ctx.ts';
import { createPool } from './db.ts';
import { openAIEmbed } from './embed.ts';
import { info, warn } from './log.ts';
import { fmtSizes, MemoryGuard, resolveMemory, Sizing } from './memory.ts';
import type { Resolved } from './memory.ts';
import { migrate } from './migrate.ts';
import { runEmbed, runExpire, runIngest } from './run.ts';
import type { RunResult } from './run.ts';
import { formatTable } from './format.ts';
import { searchCorpus } from './search.ts';
import type { SearchResult } from './search.ts';
import { readStats } from './stats.ts';
import type { Stats } from './stats.ts';

const HELP = `corpus: a rolling corpus of English GDELT headlines in Postgres + pgvector.

Usage: corpus <command> [options]

Commands:
  migrate [--baseline]   Create or update the schema (needs the pgvector extension).
                         --baseline: record an existing backend-created schema as applied.
  ingest                 One run: embed pending titles, download the GKG files of the last
                         CORPUS_DAYS not ingested yet (newest first), expire old rows, VACUUM.
  watch [--every N]      Run 'ingest' every N minutes (default CORPUS_INTERVAL_MINUTES = 15), each
                         run in a fresh child process so memory is returned to the OS between runs.
                         --in-process: run in this process instead.
  embed                  Embed pending titles only (needs OPENAI_API_KEY).
  expire                 Delete rows older than CORPUS_DAYS and VACUUM.
  search "<question>"    Ranked headlines closest in meaning to the question.
      --days N           look back N days (default: read from the question, e.g. "last 3 days")
      --k N              results to return (1-100, default SEARCH_K)
      --countries US,IR  only headlines located in these GDELT (FIPS) country codes
      --hamming N        Hamming cutoff 0-512 (default SEARCH_HAMMING_MAX)
      --candidates N     candidates handed to the rerank (default SEARCH_MAX_CANDIDATES)
      --min-cosine X     drop hits below this cosine, -1..1 (default SEARCH_MIN_COSINE, off)
      --urls             also print each article URL
      --json             machine-readable output
  stats [--json]         Files ingested, title/article counts, embedded vs pending, date range,
                         database size, and the effective settings.
  config                 Print the effective settings (no database needed).

Settings come from the environment or a .env file (see .env.example and README.md).
Options:  -h, --help   show this help
Exit codes: 0 ok, 1 failed, 2 bad usage or settings, 3 stopped early for memory (retry later).
`;

// ---------------------------------------------------------------- setup

/** .env from the working directory, then the project folder; real environment variables win. */
function loadDotEnv() {
  for (const p of ['.env', new URL('../.env', import.meta.url).pathname])
    if (existsSync(p)) {
      process.loadEnvFile(p);
      return;
    }
}

const errMsg = (e: unknown): string => {
  const x = e as { message?: string; errors?: unknown[]; code?: string };
  // a refused connection arrives as an AggregateError with an empty message
  if (!x.message && x.errors?.length) return x.errors.map(errMsg).join('; ');
  return x.message || x.code || String(e);
};

const mb = (b: number) => `${Math.round(b / 1048576)} MB`;

/** Batch sizes, memory ceiling and guard for this process, and the startup line. */
function makeCtx(cfg: Config, quiet = false): { ctx: RunCtx; mem: Resolved } {
  const mem = resolveMemory(cfg.memory);
  const guard = new MemoryGuard({
    maxRssBytes: mem.maxRssBytes,
    heapLimitBytes: mem.heapLimitBytes,
    pauseMs: cfg.memory.pauseMs,
  });
  const ctx: RunCtx = {
    days: cfg.days,
    sizing: new Sizing(mem.sizes),
    guard,
    log: (m) => (m.startsWith('WARN ') ? warn(m.slice(5)) : info(m)),
  };
  if (!quiet)
    info(
      `memory profile ${mem.profile} (${mem.reason}); batches: ${fmtSizes(ctx.sizing.cur)}; ` +
        `rss limit ${mb(mem.maxRssBytes)}, heap limit ${mb(mem.heapLimitBytes)}`,
    );
  return { ctx, mem };
}

function describe(cfg: Config, mem: Resolved): string {
  const s = cfg.search;
  const p = mem.probe;
  return [
    'settings',
    `  corpus days        ${cfg.days}`,
    `  watch interval     ${cfg.intervalMinutes} min`,
    `  search             hamming <= ${s.hammingMax}, k ${s.k}, max candidates ${s.maxCandidates}, min cosine ${s.minCosine ?? 'off'}`,
    `  memory profile     ${mem.profile} (${mem.reason})`,
    `  batches            ${fmtSizes(mem.sizes)}`,
    `  rss limit          ${mb(mem.maxRssBytes)}${cfg.memory.maxRssMb ? '' : ' (derived)'}; heap limit ${mb(mem.heapLimitBytes)}; pause ${cfg.memory.pauseMs} ms`,
    `  host               ${mb(p.totalBytes)} RAM, ${mb(p.availableBytes)} available, rss now ${mb(p.rssBytes)}`,
    `  DATABASE_URL       ${cfg.databaseUrl ? 'set' : 'NOT SET'}`,
    `  OPENAI_API_KEY     ${cfg.openaiApiKey ? 'set' : 'not set (ingest works, embedding and search do not)'}`,
  ].join('\n');
}

function exitFor(r: RunResult): number {
  if (r.status === 'memory') return 3;
  if (r.status === 'failed') return 1;
  return r.failedFiles > 0 ? 1 : 0;
}

/** Keeps the pool for the life of a command; closed in main(). */
let pool: Pool | undefined;
const db = (cfg: Config) => (pool ??= createPool(cfg));

// ---------------------------------------------------------------- commands

async function cmdMigrate(cfg: Config, args: string[]) {
  const { values } = parseArgs({
    args,
    options: { baseline: { type: 'boolean' } },
    strict: true,
  });
  await migrate(db(cfg), info, { baseline: values.baseline });
  return 0;
}

async function cmdIngest(cfg: Config) {
  const { ctx } = makeCtx(cfg);
  const embed = cfg.openaiApiKey ? openAIEmbed(cfg.openaiApiKey) : null;
  return exitFor(await runIngest(db(cfg), ctx, embed));
}

async function cmdEmbed(cfg: Config) {
  if (!cfg.openaiApiKey)
    throw new ConfigError(
      'OPENAI_API_KEY is not set: nothing to embed titles with',
    );
  const { ctx } = makeCtx(cfg);
  return exitFor(await runEmbed(db(cfg), ctx, openAIEmbed(cfg.openaiApiKey)));
}

async function cmdExpire(cfg: Config) {
  const { ctx } = makeCtx(cfg);
  return exitFor(await runExpire(db(cfg), ctx));
}

/** Runs `corpus ingest` as a child and resolves with its exit code. */
function ingestChild(
  env: NodeJS.ProcessEnv,
  child: { current?: ReturnType<typeof spawn> },
) {
  return new Promise<number>((resolve) => {
    const p = spawn(
      process.execPath,
      [...process.execArgv, process.argv[1], 'ingest'],
      {
        stdio: 'inherit',
        env,
      },
    );
    child.current = p;
    p.on('error', (e) => {
      warn(`could not start ingest: ${e.message}`);
      resolve(1);
    });
    p.on('exit', (code) => resolve(code ?? 1));
  });
}

async function cmdWatch(cfg: Config, args: string[]) {
  const { values } = parseArgs({
    args,
    options: { every: { type: 'string' }, 'in-process': { type: 'boolean' } },
    strict: true,
  });
  const minutes = intSetting(
    values.every,
    '--every',
    cfg.intervalMinutes,
    1,
    1440,
  );
  requireDatabaseUrl(cfg);
  const { ctx } = makeCtx(cfg);
  const embed = cfg.openaiApiKey ? openAIEmbed(cfg.openaiApiKey) : null;
  const child: { current?: ReturnType<typeof spawn> } = {};
  let stop = false;
  let wake: (() => void) | undefined;
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.on(sig, () => {
      stop = true;
      child.current?.kill(sig);
      wake?.();
    });
  info(
    `watching: ingest every ${minutes} min${values['in-process'] ? ' (in this process)' : ''}; Ctrl-C to stop`,
  );
  while (!stop) {
    const t0 = Date.now();
    if (values['in-process']) {
      const r = await runIngest(db(cfg), ctx, embed);
      if (r.status === 'memory')
        warn('run stopped for memory; batches stay shrunk for the next run');
    } else {
      // a fresh process per run gives its memory back; batch sizes shrunk after a memory stop
      // are handed down as explicit settings, so the next run starts where the last one ended
      const c = ctx.sizing.cur;
      const code = await ingestChild(
        {
          ...process.env,
          CORPUS_INGEST_BATCH: String(c.ingest),
          CORPUS_EXPIRE_BATCH: String(c.expire),
          CORPUS_EMBED_BATCH: String(c.embed),
          CORPUS_EMBED_IN_FLIGHT: String(c.inFlight),
        },
        child,
      );
      child.current = undefined;
      if (code === 3 && ctx.sizing.shrink())
        warn(
          `ingest stopped for memory; next runs use ${fmtSizes(ctx.sizing.cur)}`,
        );
      else if (code !== 0 && code !== 3 && !stop)
        warn(`ingest exited with code ${code}`);
    }
    if (stop) break;
    const wait = Math.max(0, minutes * 60_000 - (Date.now() - t0));
    await new Promise<void>((r) => {
      const t = setTimeout(r, wait);
      wake = () => (clearTimeout(t), r());
    });
  }
  info('watch stopped');
  return 0;
}

async function cmdSearch(cfg: Config, args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      days: { type: 'string' },
      k: { type: 'string' },
      countries: { type: 'string' },
      hamming: { type: 'string' },
      candidates: { type: 'string' },
      'min-cosine': { type: 'string' },
      urls: { type: 'boolean' },
      json: { type: 'boolean' },
    },
  });
  const question = positionals.join(' ').trim();
  if (!question)
    throw new ConfigError(
      'search needs a question, e.g. corpus search "tanker attacks in the last 3 days"',
    );
  const days = intSetting(values.days, '--days', undefined, 1, MAX_CORPUS_DAYS);
  const settings = searchSettings(process.env, {
    hamming: values.hamming,
    k: values.k,
    candidates: values.candidates,
    minCosine: values['min-cosine'],
  });
  const countries = values.countries
    ?.split(',')
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  for (const c of countries ?? [])
    if (!/^[A-Z]{2}$/.test(c))
      throw new ConfigError(
        `--countries takes two-letter GDELT (FIPS) codes like US,IR, got "${c}"`,
      );
  if (!cfg.openaiApiKey)
    throw new ConfigError(
      'OPENAI_API_KEY is not set: search embeds the question with OpenAI',
    );
  const r = await searchCorpus(question, {
    pool: db(cfg),
    embed: openAIEmbed(cfg.openaiApiKey),
    settings,
    maxDays: cfg.days,
    days,
    countries,
  });
  if (values.json) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else if (!r.error)
    process.stdout.write(
      formatTable(r, !!values.urls, process.stdout.columns || 120),
    );
  if (r.error) {
    process.stderr.write(`error: ${r.error}\n`);
    return 1;
  }
  return 0;
}

const when = (s: string | null) =>
  s ? s.slice(0, 16).replace('T', ' ') + ' UTC' : '-';
const n = (x: number) => x.toLocaleString('en-US');

function printStats(st: Stats, cfg: Config, mem: Resolved) {
  const pct = st.titles ? ((st.embedded / st.titles) * 100).toFixed(1) : '0';
  const expectedFiles = cfg.days * 96;
  process.stdout.write(
    [
      'corpus',
      `  files ingested     ${n(st.files)} of ~${n(expectedFiles)} for ${cfg.days} days (${when(st.filesFrom)} .. ${when(st.filesTo)})`,
      `  last ingest        ${when(st.lastIngestAt)}`,
      `  titles             ${n(st.titles)}`,
      `  articles           ${n(st.articles)} (published ${when(st.articlesFrom)} .. ${when(st.articlesTo)})`,
      `  embedded           ${n(st.embedded)} (${pct}%), pending ${n(st.pending)}`,
      `  database size      ${mb(st.dbBytes)} (` +
        Object.entries(st.tableBytes)
          .map(([t, b]) => `${t.replace('corpus_', '')} ${mb(b)}`)
          .join(', ') +
        ')',
      '',
      describe(cfg, mem),
      '',
    ].join('\n'),
  );
}

async function cmdStats(cfg: Config, args: string[]) {
  const { values } = parseArgs({
    args,
    options: { json: { type: 'boolean' } },
    strict: true,
  });
  const st = await readStats(db(cfg));
  const { mem } = makeCtx(cfg, true);
  if (values.json)
    process.stdout.write(
      JSON.stringify(
        {
          ...st,
          config: {
            days: cfg.days,
            search: cfg.search,
            memory: {
              profile: mem.profile,
              reason: mem.reason,
              sizes: mem.sizes,
              maxRssBytes: mem.maxRssBytes,
              heapLimitBytes: mem.heapLimitBytes,
            },
          },
        },
        null,
        2,
      ) + '\n',
    );
  else printStats(st, cfg, mem);
  return 0;
}

function cmdConfig(cfg: Config) {
  process.stdout.write(describe(cfg, makeCtx(cfg, true).mem) + '\n');
  return 0;
}

// ---------------------------------------------------------------- main

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    process.stdout.write(HELP);
    return cmd ? 0 : 2;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    process.stdout.write(HELP);
    return 0;
  }
  const known = [
    'migrate',
    'ingest',
    'watch',
    'embed',
    'expire',
    'search',
    'stats',
    'config',
  ];
  if (!known.includes(cmd)) {
    process.stderr.write(`error: unknown command "${cmd}"\n\n${HELP}`);
    return 2;
  }
  loadDotEnv();
  const cfg = loadConfig();
  if (cmd !== 'config') requireDatabaseUrl(cfg);
  switch (cmd) {
    case 'migrate':
      return cmdMigrate(cfg, rest);
    case 'ingest':
      return cmdIngest(cfg);
    case 'watch':
      return cmdWatch(cfg, rest);
    case 'embed':
      return cmdEmbed(cfg);
    case 'expire':
      return cmdExpire(cfg);
    case 'search':
      return cmdSearch(cfg, rest);
    case 'stats':
      return cmdStats(cfg, rest);
    default:
      return cmdConfig(cfg);
  }
}

let code = 1;
try {
  code = await main(process.argv.slice(2));
} catch (e) {
  const usage =
    e instanceof ConfigError ||
    (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  process.stderr.write(`error: ${errMsg(e)}\n`);
  if (process.env.CORPUS_DEBUG) console.error(e);
  code = usage ? 2 : 1;
} finally {
  await pool?.end().catch(() => undefined);
}
process.exit(code);
