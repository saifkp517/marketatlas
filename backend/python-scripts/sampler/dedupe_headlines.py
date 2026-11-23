#!/usr/bin/env python3
"""Step 2: merge near-duplicate headlines into stories.

Reads the output of embed_headlines.py. Any two headlines with cosine
similarity >= threshold (default 0.9) are treated as the same story.

Clustering is greedy "leader" clustering: walk headlines in order; each
not-yet-assigned headline starts a new story and absorbs every other
unassigned headline within the threshold of it. Unlike connected components,
this can't chain A~B~C into one story when A and C are actually different.

For each story it records:
    dup_count   how many raw headlines it absorbed (size signal)
    sources     the SET of outlets, "|"-joined (sets can be unioned per
                cluster later; counts can't be summed without double-counting)
    n_sources   size of that set

Usage:
    python dedupe_headlines.py --in-dir out --threshold 0.9

Reads (in --in-dir):   headlines.csv, embeddings.npy
Writes (in --in-dir):  headlines.csv  (adds story_id column)
                       stories.csv    (one row per story)
"""
import argparse
import re
from pathlib import Path

import numpy as np
import pandas as pd
import tldextract

# Public Suffix List, bundled with tldextract: knows "com.pk", "co.uk", "tv", ...
# Empty suffix_list_urls = never download; use the snapshot shipped with the package.
_EXTRACT = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)


def normalize_source(raw) -> str:
    """Outlet name = registrable domain minus its public suffix.
    'https://www.Reuters.com/world/x' / 'reuters.com' / 'Reuters' -> 'reuters';
    'tribune.com.pk' -> 'tribune'; 'samaa.tv' -> 'samaa'."""
    if pd.isna(raw) or not str(raw).strip():
        return "unknown"
    s = str(raw).strip().lower()
    s = re.sub(r"^[a-z]+://", "", s).split("/")[0]
    s = re.sub(r"\s+", "", s)  # "Al Jazeera" -> "aljazeera"
    return _EXTRACT(s).domain or s or "unknown"


def leader_cluster(emb: np.ndarray, threshold: float) -> np.ndarray:
    """Return story_id per row. Embeddings must be L2-normalized."""
    story_id = np.full(len(emb), -1, dtype=np.int64)
    next_id = 0
    for i in range(len(emb)):
        if story_id[i] != -1:
            continue
        unassigned = np.flatnonzero(story_id == -1)
        sims = emb[unassigned] @ emb[i]
        story_id[unassigned[sims >= threshold]] = next_id  # includes i itself
        next_id += 1
    return story_id


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--column", default="headline")
    p.add_argument("--source-column", default="source")
    p.add_argument("--threshold", type=float, default=0.9)
    args = p.parse_args()

    emb = np.load(args.in_dir / "embeddings.npy")
    df = pd.read_csv(args.in_dir / "headlines.csv")
    if len(emb) != len(df):
        raise SystemExit(f"Row mismatch: {len(emb)} embeddings vs {len(df)} headlines")

    if args.source_column in df.columns:
        df["source_norm"] = df[args.source_column].map(normalize_source)
    else:
        print(f"WARNING: no '{args.source_column}' column; every source counted as 'unknown'")
        df["source_norm"] = "unknown"

    df["story_id"] = leader_cluster(emb, args.threshold)

    # Leader = first headline of each story; leader_row indexes embeddings.npy
    g = df.groupby("story_id", sort=True)
    stories = pd.DataFrame({
        "leader_row": g.head(1).index.to_numpy(),
        args.column: g[args.column].first(),
        "dup_count": g.size(),
        "sources": g["source_norm"].agg(lambda s: "|".join(sorted(set(s)))),
    })
    stories["n_sources"] = stories["sources"].str.count(r"\|") + 1
    stories = stories.reset_index()  # story_id becomes a column

    df.to_csv(args.in_dir / "headlines.csv", index=False)
    stories.to_csv(args.in_dir / "stories.csv", index=False)

    merged = len(df) - len(stories)
    print(f"{len(df):,} headlines -> {len(stories):,} stories "
          f"({merged:,} near-duplicates merged at threshold {args.threshold})")
    for _, r in stories[stories["dup_count"] > 1].nlargest(5, "dup_count").iterrows():
        print(f"  x{r['dup_count']} ({r['n_sources']} sources)  {r[args.column]}")


if __name__ == "__main__":
    main()
