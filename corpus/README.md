# corpus

A rolling corpus of English [GDELT](https://www.gdeltproject.org/) headlines in Postgres + pgvector, with a CLI.

- **Ingest**: every 15 minutes GDELT publishes a GKG file. `ingest` downloads the ones from the last `CORPUS_DAYS` that are missing (newest first), keeps English headlines, dedups by URL and title hash, and stores them.
- **Embed**: each new title is embedded with OpenAI `text-embedding-3-small` at 512 dims (stored as `halfvec(512)` plus a 1-bit sign copy).
- **Expire**: rows older than the window are deleted, then `VACUUM`.
- **Search**: a plain-English question ("tanker attacks in the last 3 days") gets its time window parsed by code, is embedded, scanned by Hamming distance on the sign bits, and reranked by cosine.

It is extracted from `backend/src/storage/` and has no imports from `backend/`. Plain `pg`, no NestJS, no ORM; the schema is the backend's migration SQL.

## Setup

Needs Node 24 (it runs `.ts` directly) and Postgres with pgvector 0.7 or newer.

```bash
cd corpus
npm install
cp .env.example .env        # set DATABASE_URL, OPENAI_API_KEY
node src/cli.ts migrate
node src/cli.ts ingest      # first run backfills CORPUS_DAYS days, newest first
node src/cli.ts search "tanker attacks in the last 3 days"
```

`npx tsx src/cli.ts ...` works the same. For a compiled binary: `npm run build`, then `node dist/cli.js ...` (or `npm link` for a `corpus` command). `.env` is read from the working directory, then from this folder; real environment variables win.

## Commands

| Command | What it does |
| --- | --- |
| `migrate [--baseline]` | Creates the extension and tables, including the hand-written covering scan index. Safe to repeat. `--baseline` records an existing backend-created schema as applied without running it. |
| `ingest` | One run: embed pending titles, ingest missing files, expire, `VACUUM corpus_title`. Takes the same Postgres advisory lock as the backend job, so two runs never overlap. |
| `watch [--every N] [--in-process]` | `ingest` every N minutes (default `CORPUS_INTERVAL_MINUTES`, 15). Each run is a child process, so memory goes back to the OS between runs. |
| `embed` | Embed pending titles only. Needs `OPENAI_API_KEY`. |
| `expire` | Delete rows older than `CORPUS_DAYS`, then `VACUUM`. |
| `search "<question>"` | Ranked headlines. Flags below. |
| `stats [--json]` | Files ingested, title and article counts, embedded vs pending, date ranges, database size, effective settings. |
| `config` | Effective settings and the memory profile, no database needed. |

Illustrative output:

```bash
$ node src/cli.ts search "Houthi attacks on shipping since Monday" --k 5 --countries YM,IR --urls
question: Houthi attacks on shipping since Monday
topic:    Houthi attacks on shipping   window: 4 days   candidates: 212   (hamming <= 200, k 5, min cosine off)

#   cos    ham  date (UTC)  n   source                title
1   0.7412 118  12-10 14:15 3   reuters.com           Houthis claim new drone attack on tanker in Red Sea
    https://www.reuters.com/...
```

Search flags (each overrides the matching env value for one call):

| Flag | Meaning |
| --- | --- |
| `--days N` | Look back N days, instead of reading it from the question. Clamped to `CORPUS_DAYS`. |
| `--k N` | Results returned (1-100). |
| `--countries US,IR` | Only headlines located in these GDELT (FIPS) country codes. |
| `--hamming N` | Hamming cutoff, 0-512. |
| `--candidates N` | Candidates handed to the cosine rerank. |
| `--min-cosine X` | Drop hits below this cosine. |
| `--urls` | Print each article URL. |
| `--json` | JSON on stdout (logs go to stderr). |

The question may carry its own window: last/past N hours, days or weeks, today, yesterday, this week, last week, since Monday, since Dec 5, since 2026-12-05. Anything longer than `CORPUS_DAYS` is clamped to it.

Exit codes: `0` ok, `1` failed (database, GDELT, or files that errored), `2` bad usage or bad settings, `3` a run stopped early because memory stayed over the limit (nothing is lost; the next run continues).

## Environment

All optional except `DATABASE_URL`. Bad values stop the program with a message naming the variable and exit code 2.

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | none | Postgres connection string. |
| `OPENAI_API_KEY` | none | Without it `ingest` stores headlines but skips embedding (warning); `embed` and `search` fail with a clear error. |
| `CORPUS_DAYS` | `15` | Corpus size in days, integer 1-90. Sets the ingest window, expiry cutoff, embed window and the search clamp (including "last N days" in questions). |
| `CORPUS_INTERVAL_MINUTES` | `15` | `watch` period, 1-1440. |
| `SEARCH_HAMMING_MAX` | `200` | Hamming cutoff on the 512 sign bits, 0-512. Unrelated titles sit near 256, so 200 is loose. |
| `SEARCH_K` | `30` | Results after the rerank, 1-100. |
| `SEARCH_MAX_CANDIDATES` | `500` | Nearest candidates from the Hamming scan, 1-10000. |
| `SEARCH_MIN_COSINE` | off | Drop hits under this cosine, -1..1. Empty or `off` disables it. |
| `CORPUS_MEMORY` | `auto` | `auto`, `low` or `normal`. See below. |
| `CORPUS_MAX_RSS_MB` | derived | Resident-memory ceiling in MB (64 or more). |
| `CORPUS_MEMORY_PAUSE_MS` | `2000` | Pause after the ceiling is crossed, 0-60000. |
| `CORPUS_INGEST_BATCH` | profile | Records per ingest write, 1-20000. |
| `CORPUS_EXPIRE_BATCH` | profile | Rows per expiry `DELETE`, 1-100000. |
| `CORPUS_EMBED_BATCH` | profile | Titles per embeddings request, 1-2048. |
| `CORPUS_EMBED_IN_FLIGHT` | profile | Embeddings requests at once, 1-8. |

`corpus config` (or `stats`) prints what these resolve to on the current host.

## Low-memory hosts (512 MB VPS)

**Startup.** `auto` reads total RAM (or the container limit), available RAM and V8's old-space ceiling. Under 1.5 GB total, under 400 MB available, or a `--max-old-space-size` below 256 MB, it picks the `low` profile; otherwise `normal`. `CORPUS_MEMORY=low|normal` forces one, and any `CORPUS_*_BATCH` variable overrides a single value.

| Profile | ingest batch | expire batch | embed batch x in flight |
| --- | --- | --- | --- |
| `normal` | 1000 | 5000 | 1000 x 2 |
| `low` | 200 | 1000 | 200 x 1 |

**While running.** Every 100 lines of a file (and before each embed round) the process compares `rss` with `CORPUS_MAX_RSS_MB` and `heapUsed` with 85% of the heap ceiling. The default rss ceiling is 75% of RAM, but no more than what is free now plus what the process already holds, never below 128 MB. When either is crossed:

1. the current batch is written out early,
2. every batch size is halved (floors: 50 / 250 / 25 / 1),
3. the run pauses `CORPUS_MEMORY_PAUSE_MS` (and calls `gc()` if node has `--expose-gc`),
4. if usage is still over, the run **stops cleanly**: the file is not logged as ingested, so the next run redoes it (rows already written are deduplicated), the lock is released, `VACUUM` is skipped, and the exit code is 3.

In `watch`, a stop shrinks the batch sizes handed to later child runs, so they start smaller.

**Allocation failures.** `ENOMEM`, Postgres `out of memory` (SQLSTATE 53200) and V8's `Invalid string length` / `Array buffer allocation failed` are caught per file, per embed batch and per expiry step: the batch sizes are halved, the work is retried once at the smaller size, and if it fails again that file or batch is skipped (logged) and the run continues. Other errors are not retried here.

**Recommended node flag.** V8's default heap on a small host can be larger than the machine can afford, and a real "heap out of memory" aborts the process without a chance to react. Cap it so the heap check fires first:

| RAM | `NODE_OPTIONS` |
| --- | --- |
| 512 MB (shared with Postgres) | `--max-old-space-size=192` |
| 1 GB | `--max-old-space-size=384` |
| 2 GB | `--max-old-space-size=768` |

```bash
NODE_OPTIONS=--max-old-space-size=192 node src/cli.ts watch
```

Also: keep Postgres's own `shared_buffers` and `work_mem` small on that box, and add a few hundred MB of swap as a last resort.

## Notes

- `search` writes one row per call to `corpus_query` (question, window, timings), as the backend does.
- New migrations: add a `migrations/<timestamp>_<name>.sql` file; statements are separated by `--> statement-breakpoint`. `drizzle-kit` is not used.
- `src/records.ts` is a library helper from the backend (read a corpus file back as classifier records); the CLI does not use it.
- Tests need no database: `npm test`. Type check: `npm run typecheck`.
