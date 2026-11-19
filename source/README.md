# source

GDELT chokepoint monitor, TypeScript (Nest.js). Being ported from the earlier Python version.

Ported so far: the classifier (`src/classify/`). Not yet ported: fetch, backfill, compact, spike alerts, `/articles` API.

- Rules: [config/zones.yaml](config/zones.yaml), [config/markets.yaml](config/markets.yaml)
- What we filter on: [FILTERING_CRITERIA.md](FILTERING_CRITERIA.md)
- Planned Postgres schema: [../docs/schema.sql](../docs/schema.sql)

```bash
npm install
npm test
npm run build && npm start   # GET /health on :8001
```
