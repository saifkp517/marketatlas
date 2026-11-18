#!/usr/bin/env python3
"""Step 4b: merge clusters that are about the same story.

HDBSCAN with a small min_cluster_size can cut one story into several clusters
(e.g. one Hormuz mine-strike story came out as 6 clusters). Split (step 4) only
fixes the opposite problem, so this step runs right after it:

  1. Centroid of each cluster = coherence.centroid (dup-weighted, ORIGINAL embeddings).
  2. Take the most similar pair of clusters. If their centroid similarity is
     >= merge_above, merge them, as long as the merged cluster's coherence stays
     >= split_below (otherwise step 4 would have split it; the pair is skipped).
  3. Recompute the merged centroid and repeat until no pair qualifies.

Greedy, closest pair first, so chains (A~B, B~C) merge one step at a time and
every merge is re-checked against the guard.

Reads (in --in-dir):   stories.csv, clusters.csv, embeddings.npy, config.toml
Writes (in --in-dir):  stories.csv  (cluster_id renumbered after merging)
                       clusters.csv (same columns as step 4; keywords recomputed)
"""
import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from coherence import centroid, cluster_keywords, coherence, load_config


def merge(groups: dict[int, np.ndarray], emb: np.ndarray, w: np.ndarray,
          merge_above: float, min_coherence: float) -> tuple[dict[int, np.ndarray], list[str]]:
    """groups: cluster_id -> story row indices. Returns merged groups (keyed by the
    surviving id) and a log line per merge."""
    groups = dict(groups)
    cents = {c: centroid(emb[i], w[i]) for c, i in groups.items()}
    blocked: set[tuple[int, int]] = set()
    log = []
    while True:
        ids = list(groups)
        if len(ids) < 2:
            break
        m = np.vstack([cents[c] for c in ids])
        sim = m @ m.T
        np.fill_diagonal(sim, -1)
        for a, b in blocked:
            if a in groups and b in groups:
                sim[ids.index(a), ids.index(b)] = sim[ids.index(b), ids.index(a)] = -1
        i, j = np.unravel_index(np.argmax(sim), sim.shape)
        if sim[i, j] < merge_above:
            break
        a, b = ids[i], ids[j]
        idx = np.concatenate([groups[a], groups[b]])
        coh = coherence(emb[idx], w[idx])
        if coh < min_coherence:
            blocked.add((min(a, b), max(a, b)))
            log.append(f"  skip  {a} + {b}  similarity {sim[i, j]:.3f}  merged coherence {coh:.2f} < {min_coherence}")
            continue
        keep, gone = min(a, b), max(a, b)
        groups[keep] = idx
        cents[keep] = centroid(emb[idx], w[idx])
        del groups[gone], cents[gone]
        log.append(f"  merge {keep} + {gone}  similarity {sim[i, j]:.3f}  coherence {coh:.2f}  ({len(idx)} stories)")
    return groups, log


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--column", default="headline")
    p.add_argument("--config", type=Path, default=None)
    args = p.parse_args()
    cfg = load_config(args.config)
    merge_above = cfg["merge"]["merge_above"]
    min_coh = cfg["coherence"]["split_below"]

    stories = pd.read_csv(args.in_dir / "stories.csv")
    old = pd.read_csv(args.in_dir / "clusters.csv").set_index("cluster_id")
    emb = np.load(args.in_dir / "embeddings.npy")[stories["leader_row"].to_numpy()]
    w = stories["dup_count"].to_numpy(dtype=float)

    groups = {int(c): g.index.to_numpy() for c, g in stories[stories["cluster_id"] >= 0].groupby("cluster_id")}
    merged, log = merge(groups, emb, w, merge_above, min_coh)

    new_ids = np.full(len(stories), -1)
    rows = []
    for cid, (keep, idx) in enumerate(sorted(merged.items())):
        new_ids[idx] = cid
        members = sorted(int(c) for c in stories.loc[idx, "cluster_id"].unique())
        g = stories.loc[idx].sort_values("dup_count", ascending=False)
        rows.append({"cluster_id": cid, "parent_id": int(old.loc[members[0], "parent_id"]),
                     "n_stories": len(idx), "coherence": round(coherence(emb[idx], w[idx]), 3),
                     "examples": " || ".join(g[args.column].head(3)), "_text": " ".join(g[args.column])})

    stories["cluster_id"] = new_ids
    clusters = pd.DataFrame(rows, columns=["cluster_id", "parent_id", "n_stories", "coherence", "examples", "_text"])
    if len(clusters):
        clusters.insert(2, "keywords", cluster_keywords(clusters["_text"].tolist()))
    clusters = clusters.drop(columns="_text")

    stories.to_csv(args.in_dir / "stories.csv", index=False)
    clusters.to_csv(args.in_dir / "clusters.csv", index=False)

    n_merges = sum(line.startswith("  merge") for line in log)
    print(f"\n{len(groups)} clusters -> {n_merges} merges (centroid similarity >= {merge_above}, "
          f"merged coherence >= {min_coh}) -> {len(clusters)} clusters")
    for line in log:
        print(line)


if __name__ == "__main__":
    main()
