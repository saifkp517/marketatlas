# backend

GDELT chokepoint monitor. Nest.js 11 (generated with the Nest CLI).

Ported so far: the classifier (`src/classify/`). Not yet ported: fetch, backfill, compact, spike alerts, report jobs, article text, brief.

- Rules: [config/zones.yaml](config/zones.yaml), [config/markets.yaml](config/markets.yaml) (override the folder with `SOURCE_CONFIG_DIR`)
- What we filter on: [FILTERING_CRITERIA.md](FILTERING_CRITERIA.md)

## Setup

```bash
npm install
```

## Run

```bash
npm run start:dev    # watch mode
npm run start:prod   # after npm run build
```

Listens on `PORT` (default 8001). `GET /health` returns `{"ok":true,"service":"source"}`. API docs (Swagger): http://localhost:8001/docs, JSON at `/docs-json`.

## Test

```bash
npm test             # unit tests (*.spec.ts next to the code)
npm run test:e2e     # end-to-end tests in test/
npm run lint
```
