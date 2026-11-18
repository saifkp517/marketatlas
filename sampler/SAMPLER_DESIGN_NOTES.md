# Smart News Sampler — Architecture & Design Notes

Source of truth for the current architecture, for humans and agents. Also raw
material for the write-up. Keep it in sync when the code changes.

**Goal:** take thousands of raw news headlines (e.g. a GDELT GKG pull, ~9k/day),
collapse rewrites into stories, group stories into topics, split topics that
are really several stories, rank them, and write a plain-language report of the top ones.

**Status legend:** ✅ built & tested on mock data · 📝 designed, not built

---

## Pipeline at a glance

```
headlines file
  → 1 embed → 2 dedupe → 3 cluster → 4 split → 5 score & rank → 6 representatives → 7 report.md
  (no LLM calls anywhere)
```

| # | Script | Job | Status |
|---|---|---|---|
| 1 | `embed_headlines.py` | headline text → 384-dim vectors | ✅ |
| 2 | `dedupe_headlines.py` | headlines → stories; size (`dup_count`) + sources | ✅ |
| 3 | `cluster_stories.py` | stories → topics (UMAP + HDBSCAN) | ✅ |
| 4 | `split_clusters.py` | recursive split of loose topics, then drop incoherent ones | ✅ |
| 5 | `rank_clusters.py` | 4 normalized terms → weighted score → order | ✅ |
| 6 | `pick_representatives.py` | 3–5 best headlines per top cluster | ✅ |
| 7 | `write_report.py` | metrics → plain-language labels → `report.md` (no LLM) | ✅ |
| — | `pipeline.py` | runs 1–6, sets `min_cluster_size` dynamically | ✅ |
| — | `coherence.py` | shared: config loader, centroid, coherence, keywords | ✅ |
| — | `config.toml` | thresholds and weights for steps 4–6 | ✅ |

Run (use the `venv/` interpreter, which has the deps):

```bash
rm -rf out && python pipeline.py headlines.csv --min-cluster-size 3
```

Flags: `--column`, `--source-column`, `--time-column`, `--window-hours`,
`--out-dir`, `--dedupe-threshold`, `--min-cluster-size` (else auto),
`--mcs-frac/--mcs-min/--mcs-max`, `--n-components`, `--min-samples`, `--config`.

## Output layout

One table per level; each step adds or rewrites columns instead of copying.

```
out/
  headlines.csv         per raw headline: text, source, timestamp, story_id, source_norm
  embeddings.npy        per headline (stories reference their leader's row)
  stories.csv           per story: story_id, leader_row, text, dup_count, sources, n_sources, cluster_id
  clusters.csv          per cluster, ranked: score + every term raw and normalized
  representatives.json  top_n clusters with their picked headlines (step 7's input)
  report.md            step 7: the final plain-language report (Markdown)
```

`cluster_id` lives only on stories. Anything needing it per headline joins on
`story_id`.

## config.toml

```toml
[coherence]
split_below = 0.65      # split attempt below this (raised from 0.50, see §4 finding)
drop_below = 0.35       # still below after splitting → noise
max_split_depth = 3     # up to 8 pieces
min_child_size = 5      # stories per half, minimum
min_gain = 0.05         # required coherence gain for a split to be kept

[weights]               # on clipped min-max normalized terms
sources = 0.45
size = 0.25
velocity = 0.20
coherence = 0.10

[ranking]
window_hours = 0        # 0 = whole run span
velocity_dead_zone = 0.3  # |velocity| < this → 0 (steady)
clip_pct = 5            # cap terms at p5/p95 before min-max

[output]
top_n = 20
representatives = 5
```

---

## 1. Embed (✅)

- `all-MiniLM-L6-v2`, local, CPU-only PyTorch (~200 MB vs ~2.5 GB with CUDA):
  `pip install torch --index-url https://download.pytorch.org/whl/cpu`
- Vectors are L2-normalized → cosine similarity is a dot product.
- Example: "Fed holds interest rates steady amid cooling inflation" vs "Federal
  Reserve keeps rates unchanged as price growth slows" = **0.607**, with almost
  no shared words.

## 2. Dedupe — headlines become stories (✅)

- Cosine ≥ 0.9 = same story. **Greedy leader clustering** (not connected
  components) avoids chaining (A≈B, B≈C, A≠C).
- `dup_count` = size signal (40 rewrites count 40).
- `sources` = **set** of normalized outlets (`https://www.Reuters.com/x`,
  `reuters.com`, `Reuters` → `reuters`). Sets, because distinct-source counts
  can't be summed across stories; topic-level sources are a **union**.
- Outlet name = registrable domain minus its public suffix, via `tldextract`
  and its bundled Public Suffix List (no network at runtime).
  `tribune.com.pk` → `tribune`, `samaa.tv` → `samaa`, `bbc.co.uk` → `bbc`.
  - **Why (2026-11-17):** the earlier hand-written suffix list didn't know
    endings like `.com.pk`, `.tv`, `.az`, `.cn`, so it kept the country code:
    5 Pakistani outlets all became `pk`, 4 `.tv` sites became `tv`, 3 `.az`
    sites became `az`. On the 2026-11-15 09:00 run, 201 raw domains became
    189 outlets; now 199.
  - **Effect on real runs:** 12 of 114 (00:00) and 7 of 119 (09:00) clusters
    gained outlets (usually +1). The top 20 kept the same members; in the
    00:00 run three pairs swapped neighbouring ranks (4↔5, 12↔14, 18↔19).
  - **Known leftovers:** `news.az` and `english.news.cn` both become `news`;
    `aol.com` and `aol.co.uk` merge (same outlet, fine).

## 3. Cluster — stories become topics (✅)

- **UMAP (5 dims, cosine, `min_dist=0`) → HDBSCAN.** HDBSCAN picks the number
  of clusters and labels junk as noise (`-1`).
- Dynamic `min_cluster_size = clamp(round(n_stories × 0.005), 2, 100)`
  (1,000 stories → 5; 9,000 → 45). On tiny mock data pass
  `--min-cluster-size 3`, because 2 fragments stories (the mock Fed story split in two).
- `--min-samples` makes HDBSCAN stricter about stray points.

## 4. Split — un-gluing topics (✅)

HDBSCAN sometimes glues several real stories into one topic (Ukraine + Gaza +
ceasefire talks as one "war" cluster). Step 4 fixes that using **coherence**.

### Coherence (`coherence.py`, shared by steps 4 and 6)

```
centroid  = dup_count-weighted mean of members' ORIGINAL embeddings (never UMAP)
coherence = dup_count-weighted mean cosine similarity of members to the centroid
```

UMAP distorts distances, so it's only used for finding clusters, never for
measuring them. A single-story cluster has coherence 1.0.

### The split rule

1. Every cluster with coherence < `split_below` gets a split attempt,
   **including those under `drop_below`**. A 0.3 cluster is exactly the
   "two stories glued together" case.
2. Cut with agglomerative clustering, k=2 (Ward on normalized vectors:
   deterministic, fast, balanced cuts).
3. Accept the cut only if **both** hold:
   - each half has ≥ `min_child_size` stories
   - the halves' weighted mean coherence beats the parent's by ≥ `min_gain`
   
   "Each half more coherent than the parent" alone is too weak, because almost
   any cut of any group raises coherence a little, even for one genuine story.
4. Accepted halves still under `split_below` recurse, up to `max_split_depth`.
5. **Then** re-measure, and drop anything still < `drop_below` as noise.

Split runs **before** the drop. Dropping first would throw away two good
stories instead of separating them.

Every run prints the coherence distribution (percentiles + histogram with the
split/drop zones marked), so thresholds are set from data, not guessed.

### Finding: the centroid inflates coherence for mixed clusters ⚠️

Test: Chile-earthquake and Portugal-election clusters glued into one
artificially. The blob scored **0.594**, above `split_below` 0.5, so no split
was attempted. Each member is compared to a centroid halfway between the
two stories, so everyone gets partial credit.

With `split_below = 0.65` the same blob split cleanly into 0.78 + 0.80.
Ukraine (0.64, one genuine story) was also tried and **correctly kept whole**,
because `min_gain` rejected the cut. So:

- the split logic works, and `min_gain` is what protects real stories;
- so the default is now **`split_below = 0.65`**. A high threshold is safe: the
  worst case is a few extra split attempts that `min_gain` rejects. Still
  fine-tune it from the histogram on the first real GKG run (mock clean
  clusters sit at 0.64–0.80).

## 5. Score & rank (✅)

### The terms

| Term | Raw value | Computed from |
|---|---|---|
| sources | `log(n_sources)`, union of outlet sets | stories |
| size | `log(Σ dup_count)` | stories |
| velocity | `log(recent_share / previous_share)` | raw headlines (join on `story_id`) |
| coherence | from step 4 | clusters |

### Velocity, share-based

1. Window = whole run span, or `window_hours` ending at the newest headline.
2. One shared midpoint for all clusters. Per-cluster windows would make a
   6-hour burst look "steady".
3. Shares are relative to **all** headlines in each half (noise included = the
   whole news flow), add-one smoothed:

```
recent_share   = (recent_c + 1)   / (total_recent   + n_clusters)
previous_share = (previous_c + 1) / (total_previous + n_clusters)
velocity       = log(recent_share / previous_share)
```

Why shares: on a busy news day every cluster's raw count goes up, so raw
counts make everything look like it's surging. Shares ask whether this topic is
taking a bigger slice of the news than before. Why smoothing on counts and not
`+1` on shares: shares are tiny fractions (0.04), and adding 1 to them would
flatten every velocity to ≈ 0.

Consequence on mock data: Ukraine (steady in raw counts) gets −0.23, because
the earthquake burst grew the recent half's total, so Ukraine's *share* shrank.
That's mathematically right, but it's wobble, not news.

**Dead zone:** any velocity within ±`velocity_dead_zone` (0.3) is set to 0
before normalizing. Steady stories score neutral, and only genuine surges and
fades move the ranking.

### Normalize, then weight: clipped min-max

Each term is **capped at its 5th and 95th percentile** across clusters
(`clip_pct`), then min-max scaled to 0..1 (a constant term → 0):

```
score = 0.45·sources + 0.25·size + 0.20·velocity + 0.10·coherence
```

Logs come first: size and sources are long-tailed.

Why this normalizer (three were tried on mock data):

| Method | Problem | Mock result |
|---|---|---|
| plain min-max | one giant outlier squashes everyone else near 0 | fine on 5 clusters, fragile at scale |
| percentile ranks | throw away magnitude: 5 vs 6 outlets = a full step; a +1.71 surge barely beats 0 | Fed fell **below MoonDog** ✗ |
| **clipped min-max** ✅ | none so far: the cap handles outliers, scaling keeps gaps | Fed back above MoonDog |

Caveats:
- Scores are comparable **within a run only**. Don't chart them over time.
- On very few clusters the clip barely bites, and the smallest value still gets 0
  (the Fed's size). That's expected. The cap matters at hundreds of clusters.

### Output

`clusters.csv` holds every term's raw and normalized value and the score, sorted
by rank. The console prints the top 20:

```
rank score |     sources |        size |     velocity |   coherence | keywords
   1  0.93 |    9   1.00 |   14   0.72 | +2.47   1.00 | 0.80   1.00 | chile, earthquake …
   2  0.68 |    9   1.00 |   12   0.57 | -1.53   0.00 | 0.78   0.89 | portugal, election …
   3  0.64 |    8   0.79 |   16   0.86 | +0.00   0.36 | 0.64   0.00 | ukraine, russian …
   4  0.35 |    6   0.27 |    6   0.00 | +1.71   0.83 | 0.74   0.67 | fed, rates, cuts …
   5  0.31 |    5   0.00 |   19   1.00 | -0.52   0.22 | 0.67   0.16 | moondog, token …
```

The spam cluster (MoonDog) now ranks **last**. Its 19 headlines from 5 outlets
give it the max size, but sources (weight 0.45) puts it at the bottom.

## 6. Representatives (✅)

For each top-`n` cluster:
1. Rank member stories by similarity to the centroid (same function as coherence).
2. Exclude members below `drop_below`. These are strays HDBSCAN pulled in. Without
   this rule, the outlet-diversity rule picked MoonDog's unrelated bakery and
   octopus headlines because they "brought new outlets".
3. Greedily take the closest story that adds a new outlet, then fill up to
   `representatives` with the next closest.

Writes `representatives.json`: rank, score, keywords, size, n_sources, and the
headlines with sources, dup_count and similarity.

## 7. Report (✅)

`write_report.py` writes `out/report.md`: a run summary line, then each top
topic with plain-language labels and its representative headlines. No LLM calls
anywhere in the pipeline.

Python translates every metric into a labelled fact (deterministic, testable),
so the reader never sees a bare `velocity +2.47`:

| Metric | Label | Bands (`[summary]`) |
|---|---|---|
| sources ÷ size | Coverage: WIDE / MODERATE / CONCENTRATED, plus counts | wide ≥ 0.6; concentrated < 0.35 or < 3 outlets |
| velocity | Momentum: SURGING / RISING / STEADY / FADING / FADING FAST, plus a multiplier `exp(v)` | surging ≥ 2×; fading fast ≤ 0.5×; steady = inside the dead zone |
| coherence | Focus: TIGHT / FOCUSED / BROAD | tight ≥ 0.75; focused ≥ 0.65; else broad |
| median age | Freshness: "about N hours old" | — |
| score | not shown; rank position only | — |

**Where the bands come from.** Web research found no standard same-topic
cosine cutoff for MiniLM. Every source says thresholds don't transfer between
models or corpora, so calibrate on your own data. The bands are set from our
measured values and tied to thresholds already validated:
- Focus "broad" starts below 0.65 = `split_below`. A cluster that survives
  below it was tried for a split and refused by `min_gain`, so it's genuinely one
  broad story (Ukraine 0.64). Tight ≥ 0.75 matches single-event clusters
  (quake 0.80, Portugal 0.78).
- Momentum "steady" = the ±0.3 dead zone (≈ 0.74×–1.35×).
- Coverage: the quake's spread is 9/14 = 0.64; MoonDog's is 5/19 = 0.26.

Re-check all bands on the first real GKG run.

**Why no LLM.** Step 7 was first built to send these labels to Claude Haiku and
get a prose briefing back. Reading the generated prompt showed the labelled
report already does the job: readable, grounded only in the real headlines,
free, and deterministic. The Haiku call was removed.

---

## History of decisions

- Size and sources moved into dedupe: they're story properties.
- Velocity was first a separate module, then merged into ranking (its only consumer).
- Output went from 7 files to one table per level.
- Score v1: `0.5·log(src) + 0.3·log(size) + 0.2·log(vel)`, raw logs.
- Score v2: adds coherence and share-based velocity, min-max normalized.
- v2.1 (current): `split_below` 0.5 → 0.65; velocity dead zone ±0.3;
  normalization min-max → percentile ranks (rejected: Fed fell below spam) →
  clipped min-max.
- Split moved **before** ranking, so sub-clusters are scored like any cluster.
- Mock-data contamination (3 noise headlines inside MoonDog) is left unfixed. With
  ~60 stories the data is too small to tune against.

## Open decisions

- Fine-tune `split_below` / `drop_below` from the histogram on a real GKG run.
- Velocity window: run span (default) vs fixed `window_hours`.
- Cross-run tracking ("steady for months") needs centroid matching between runs. Deferred.
- Check the step 7 wording bands on a real run.
