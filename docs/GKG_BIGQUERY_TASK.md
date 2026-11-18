# Task: feed the smart sampler real news from GDELT GKG via Google BigQuery

You are working in `/home/saif/marketatlas/sampler`, a finished headline-sampling
pipeline that has only been tested on a 67-row mock `headlines.csv`. Your job is
to plug in real data: pull a day of GDELT GKG headlines from BigQuery, run the
pipeline on it, and report what the real data says about our thresholds.

**Read `SAMPLER_DESIGN_NOTES.md` first.** It is the source of truth for the
architecture, every step, every threshold and why it was chosen.

## The pipeline you're feeding (don't change it)

```
headlines file → 1 embed → 2 dedupe → 3 cluster → 4 split → 5 rank → 6 representatives → 7 report.md
```

Run with the `venv/` interpreter (it has the deps):
`venv/bin/python pipeline.py <file>`

The input it expects is a CSV with three columns:

| column | meaning | example |
|---|---|---|
| `headline` | the article title | `Magnitude 7.4 earthquake strikes southern Chile` |
| `source` | the outlet; any form works, it gets normalized (`https://www.reuters.com/x` → `reuters`) | `reuters.com` |
| `timestamp` | ISO 8601 UTC with time of day (velocity breaks on date-only values) | `2026-11-13T11:42:00Z` |

The column names can be overridden with `--column`, `--source-column` and
`--time-column`, but matching the defaults is simplest.

## What to build

### 1. `fetch_gkg.py`: a new step 0 that writes a pipeline-ready CSV

- Query GDELT's public GKG dataset in BigQuery. The public GDELT 2.0 project is
  `gdelt-bq`. Use the **partitioned** GKG table so you can filter by partition
  date and avoid scanning the full multi-TB table. **Verify the exact table name
  and schema yourself** (BigQuery console, `bq show`, or a `LIMIT 1` query on one
  partition) before relying on any field name in this brief.
- Field mapping to verify:
  - **headline:** GKG has no plain title column. Titles are usually inside the
    `Extras` field as `<PAGE_TITLE>…</PAGE_TITLE>`. Extract them with
    `REGEXP_EXTRACT`. Drop rows with no title.
  - **source:** `SourceCommonName` (domain).
  - **timestamp:** `DATE`, a `YYYYMMDDHHMMSS` integer. Convert it to an ISO UTC
    timestamp.
  - Keep `DocumentIdentifier` (the URL) for dedupe only. Don't pass it on.
- Clean up in SQL or Python:
  - Decode HTML entities in titles (`&amp;`, `&#39;` …).
  - Drop titles that are empty or very short (e.g. under 4 words) and
    site-boilerplate titles (e.g. just the outlet's name).
  - Drop exact duplicate URLs.
  - Keep English only for now (the English GKG table, not the translation one).
    Say in your report what you filtered and how many rows each filter removed.
- CLI: `--date YYYY-MM-DD` (one UTC day) or `--hours N` (ending now), plus
  `--limit`, `--out` (default `gkg_<date>.csv`), `--project` (the user's GCP
  billing project) and `--dry-run`.
- Auth: Google Application Default Credentials (`gcloud auth application-default login`).
  **Never** write keys, service-account JSON or project IDs into the repo or
  config. Add `google-cloud-bigquery` (and `db-dtypes` if pandas needs it) to
  `requirements.txt`, and install it into `venv/`.

### 2. Cost guardrails (non-negotiable)

GKG is huge, and querying it bills the user's GCP account.
- Always do a **dry run first** (`QueryJobConfig(dry_run=True)`) and print the
  bytes it would scan. `--dry-run` should stop there.
- Set `maximum_bytes_billed` on every real query, and make the cap a config value
  (start around 50 GB, confirm with the user).
- Select only the columns you need, and filter on the partition column.
- **Ask the user before running the first real (billed) query**, and tell them
  the dry-run byte count when you ask.

### 3. Optional: `pipeline.py --gkg-date YYYY-MM-DD`

This runs `fetch_gkg.py` then the pipeline on its output. Keep it thin, like
the other steps.

## Run it and report back

1. Fetch one recent full day. Expect roughly 5k–15k headlines after cleaning,
   and say what you actually got.
2. Run `venv/bin/python pipeline.py gkg_<date>.csv` and read `out/report.md`.
3. Report, with numbers:
   - Rows fetched, kept, and removed per filter. Stories after dedupe. The
     automatic `min_cluster_size`.
   - Clusters found, noise %, how many were split and dropped. **Paste the
     coherence histogram** that `split_clusters.py` prints.
   - **Paste the top-20 table** from `rank_clusters.py`, then sanity-check it:
     do the top topics look like the day's real news? Any spammy or
     boilerplate clusters high up?
   - Run time per step.
4. **Recommend** threshold changes based on the real distributions:
   - `[coherence]` split_below / drop_below
   - `[ranking]` velocity_dead_zone
   - the `[summary]` wording bands (focus, momentum, coverage spread)
   - the dedupe threshold (0.9)
   - the `min_cluster_size` rule
   
   These were all calibrated on mock data and are expected to move. Propose
   them with evidence. **Don't change `config.toml` until the user agrees.**

## House rules

- Discuss the approach before large changes. The user likes to agree on the
  design first.
- Keep each script single-purpose, and keep `out/` tidy (one table per level, no
  stray copies). Write raw downloads outside `out/`, or gitignore them.
- **Every code or config change must be reflected in both
  `SAMPLER_DESIGN_NOTES.md` and the Notion article** "I wrote a clustering
  algorithm to ingest 10k+ news headlines…" (Notion page id
  `4176a4af6be581d1b5c9d9e49b59bbef`). Include real numbers from the run. The
  article is public writing about the build, so accuracy matters and so does
  the story of what changed and why. Make targeted edits rather than rewrites.
- Explain things in plain English. The user is learning as they build.
