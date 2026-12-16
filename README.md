# MarketAtlas — handoff notes

Solo portfolio project. NestJS backend (`backend/`, :4000), Next.js frontend (`frontend/`, :3000),
Postgres 17 + pgvector. LLM calls go through the logged-in `claude` CLI (`backend/src/llm/claude-agent.ts`,
no API key); embeddings use OpenAI `text-embedding-3-small`.

## How data flows now (Dec 2026 refactor)

```
GDELT GKG (15-min files)
  └─ storage/ corpus  ── the ONLY GDELT downloader, runs every 15 min
       corpus_title (unique headline, halfvec(512) + bit(512)), corpus_article, rolling 15 days
       │
       └─ searchCorpus()
            ├─ chat (`agent/`): the agent searches, writes a short cited summary, and the user gets
            │  the headlines as a table (CSV export, re-run for up to 1,000)
            └─ search_news on the workspace MCP, for users' own agents
```

- **Chats** are deleted 10 days after their last message.
- **Removed:** projects and supply chains (pipeline, stories, bursts, labels, alerts, share links).
  Their tables are still in `db/schema.ts` and in existing databases; nothing reads or writes them.
  The code is in git history before this change.

## Corpus (`backend/src/storage/`)
Own drizzle config and migration history: `npx drizzle-kit migrate --config src/storage/drizzle.config.ts`.
Main migrations: `npx drizzle-kit migrate` in `backend/`. **Deploy only runs the main ones** — add the
storage step before deploying. Full 15 days ≈ 2.75 GB on disk.

## Known open issues
- **Title normalizer merges headlines** that end in " | Publisher"-style text (~1.6% of articles
  get the wrong title). Fix rule + re-hash.
- Double-encoded titles (`â€™`) create duplicate title rows.
- **Memory:** backend ~400 MB under backfill (churn, not a leak). Fixes not applied: heap cap in
  pm2, `MALLOC_ARENA_MAX=2`, 2 parallel files instead of 4.
- Search D/K constants uncalibrated; "today" inside a headline is parsed as a time window.
- Local dev DB has migration-history drift (`agent_log already exists`).

## Running locally
```bash
cd backend && npm run build && node dist/main     # :4000
cd frontend && npm run build && npm run start     # :3000 (dev server is slow)
```
