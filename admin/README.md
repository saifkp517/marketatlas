# MarketAtlas admin: benchmarks

A separate, read-only Next.js app: how the system performs (GDELT ingestion, pipeline, chat and
agents) and what the LLM calls cost. It reads Postgres directly on the server and shares no code
with `frontend/` or `backend/`.

## Run

```bash
cd admin
npm install
cp .env.example .env.local      # set DATABASE_URL and ADMIN_PASSWORD
npm run dev                     # http://localhost:3002
```

- `DATABASE_URL`: the same Postgres the backend uses. Every connection opens with
  `default_transaction_read_only=on`, so the app cannot write.
- `ADMIN_PASSWORD`: HTTP basic auth for the whole app (`proxy.ts`). Any user name works. If it is
  not set, the app answers 503 to every request.
- `FETCH_ENABLED`: match the backend (`1` when it fetches incoming news); only changes where a
  project's backfill window ends.

`npm run build && npm start` serves it in production on port 3002. `.env*` is gitignored.

## Use

- Range (7d / 14d / 30d, ending today, UTC): `?days=14`.
- Chat compare (before/after): pick two date ranges A and B; they live in the URL
  (`?aFrom=&aTo=&bFrom=&bTo=`) so a comparison can be shared. Averages are per assistant turn.
- Anything no table records is listed under "Not recorded" at the bottom of the page.

Queries are in `lib/queries.ts`.
