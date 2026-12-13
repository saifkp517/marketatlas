# MarketAtlas — handoff notes

Solo portfolio project. NestJS backend (`backend/`, :4000), Next.js frontend (`frontend/`, :3000),
Postgres 17 + pgvector. LLM calls go through the logged-in `claude` CLI (`backend/src/llm/claude-cli.ts`,
no API key); embeddings use OpenAI `text-embedding-3-small`.

## How data flows now (Dec 2026 refactor)

```
GDELT GKG (15-min files)
  └─ storage/ corpus  ── the ONLY GDELT downloader, runs every 15 min
       corpus_title (unique headline, halfvec(512) + bit(512)), corpus_article, rolling 15 days
       │
       ├─ searchCorpus()  → search_news tool on the workspace MCP (headlines only, no summary)
       │
       └─ pipeline/fetch/fetch.service.ts: each project reads corpus files,
          runs the zones/markets classifier or semantic buckets, inserts articles
          (384-dim vector cut from the corpus 512-dim one — no new embedding calls)
              └─ dedup → stories → bursts → labels (background) → opening brief
```

- **Classifier for labels:** `NODE_ENV=dev` → claude CLI, anything else → Jev on OpenRouter
  (`pipeline/incidents/incidents.service.ts`).
- **Project creation:** steward interviews the user → kitchen job `plan_watcher`
  (`agent/kitchen.ts`, `agent/planner.ts`: Sonnet prompts → searchCorpus → Haiku message)
  → user says yes → `create_watcher` builds a zones/markets config from the results' GKG themes
  (`projects/watcher.ts`, theme lift, TAX_/CRISISLEX_ blocked, WB_ kept).
- **Project page:** two tabs, **Chat** (default) and **Stories**. The chat opens with a pre-written
  brief (`pipeline/agent/opening.ts`, refreshed by `opening.service.ts` after pipeline passes),
  shows burst alerts as messages, and draws chart panels inline when the steward calls `chart_*`
  tools (stream event `{type:'chart'}` → `frontend/components/chat-chart.tsx`).
- **Removed:** Bluesky watch, semantic-create, per-project GDELT downloads, GDELT events/CAMEO,
  in-app Overview/Alerts pages (share links still have them), 14d/30d range buttons.

## Corpus (`backend/src/storage/`)
Own drizzle config and migration history: `npx drizzle-kit migrate --config src/storage/drizzle.config.ts`.
Main migrations: `npx drizzle-kit migrate` in `backend/`. **Deploy only runs the main ones** — add the
storage step before deploying. Full 15 days ≈ 2.75 GB on disk.

## Known open issues
- **Watcher configs are too loose:** ~2/20 headlines on topic for the coal project; strong themes
  like ENV_HYDRO / WATER_SUPPLY let in general news. Needs better theme/keyword rules.
- **Title normalizer merges headlines** that end in " | Publisher"-style text (~1.6% of articles
  get the wrong title). Fix rule + re-hash.
- Double-encoded titles (`â€™`) create duplicate title rows.
- **Memory:** backend ~400 MB under backfill (churn, not a leak). Fixes not applied: heap cap in
  pm2, `MALLOC_ARENA_MAX=2`, 2 parallel files instead of 4.
- Search D/K constants uncalibrated; "today" inside a headline is parsed as a time window.
- `article_event` / `gdelt_event` tables still exist but get no rows.
- Local dev DB has migration-history drift (`agent_log already exists`).
- Pre-existing eslint errors in `agent/capabilities.ts` and `agent/sessions.ts`.

## Running locally
```bash
cd backend && npm run build && node dist/main     # :4000
cd frontend && npm run build && npm run start     # :3000 (dev server is slow)
```
