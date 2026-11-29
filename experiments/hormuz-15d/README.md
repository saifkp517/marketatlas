# Strait of Hormuz, 15 days (2026-11-13 .. 2026-11-29)

GDELT news about the Strait of Hormuz as MarketAtlas ingested it: articles that passed the
relevance filter, their headline embeddings, and the GDELT events they mention.
Made by `../export_dataset.sh` from a dump of the production database.

| File | Rows | What |
|---|---|---|
| `articles.csv` | 2,940 | One row per kept article, oldest first |
| `embeddings.npy` | 2,940 x 384 | float32 headline embeddings, row i = `articles.csv` row i. OpenAI `text-embedding-3-small` at 384 dims, unit length (cosine = dot) |
| `article_events.csv` | 20,852 | Article -> GDELT GlobalEventID links (GDELT Mentions) |
| `gdelt_events.csv` | 7,502 | The linked GDELT events: date, actors, CAMEO codes, Goldstein, action location |
| `dropped_articles.csv` | 268 | A sample of articles the relevance filter rejected, with the stage that dropped them |

## articles.csv columns

- `id`: GKG record id (also `article_id` in article_events.csv)
- `ts`: publish time (UTC)
- `source`, `url`, `title`: headline only, no body text
- `places`, `orgs`, `persons`, `countries`, `themes`: GKG entities, Postgres array literals like `{a,"b, c"}`
- `tone`: GKG average tone

## Caveats

- GKG entities and GDELT event links describe what an article *mentions*, not necessarily
  what it is about. One article can link to many events.
- About 35% of event links are missing for articles fetched live (older events had already passed).
- Titles are often syndicated copies; near-duplicates (cosine >= 0.9) are common.
- No ground-truth story labels yet.
