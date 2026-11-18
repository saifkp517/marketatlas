#!/usr/bin/env python3
"""Step 4: split loose clusters, then drop incoherent ones as noise.

HDBSCAN sometimes glues two or more real stories into one topic (e.g. Ukraine,
Gaza and ceasefire talks as one "war" cluster). For every cluster:

  1. If coherence < split_below, try cutting it in two (agglomerative, k=2, on
     the ORIGINAL embeddings). Keep the cut only if
       - both halves have >= min_child_size stories, and
       - the halves' dup-weighted mean coherence beats the parent's by min_gain.
     Otherwise keep the parent and stop. Accepted halves still under
     split_below are tried again, up to max_split_depth levels.
  2. Re-measure. Anything still under drop_below becomes noise (cluster_id -1).

Split runs BEFORE the drop: a low-coherence cluster is often two good stories
stuck together, and dropping first would throw both away.

It also prints the coherence distribution so thresholds can be set from data.

Reads (in --in-dir):   stories.csv, embeddings.npy, config.toml
Writes (in --in-dir):  stories.csv  (cluster_id renumbered after split/drop)
                       clusters.csv (cluster_id, parent_id, keywords, n_stories,
                                     coherence, examples)
"""
import argparse
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import AgglomerativeClustering

from coherence import cluster_keywords, coherence, load_config


def split_recursive(idx: np.ndarray, emb: np.ndarray, w: np.ndarray, cfg: dict,
                    depth: int = 0) -> list[np.ndarray]:
    parent = coherence(emb[idx], w[idx])
    if (parent >= cfg["split_below"] or depth >= cfg["max_split_depth"]
            or len(idx) < 2 * cfg["min_child_size"]):
        return [idx]

    # Ward on L2-normalized vectors ~ cosine, and gives balanced cuts.
    labels = AgglomerativeClustering(n_clusters=2, linkage="ward").fit_predict(emb[idx])
    halves = [idx[labels == k] for k in (0, 1)]
    if min(len(h) for h in halves) < cfg["min_child_size"]:
        return [idx]
    child = np.average([coherence(emb[h], w[h]) for h in halves],
                       weights=[w[h].sum() for h in halves])
    if child - parent < cfg["min_gain"]:
        return [idx]
    return [piece for h in halves for piece in split_recursive(h, emb, w, cfg, depth + 1)]


def print_distribution(values: np.ndarray, cfg: dict) -> None:
    if not len(values):
        return
    q = np.percentile(values, [0, 10, 25, 50, 75, 90, 100])
    print("\nCoherence across clusters (after split, before drop):")
    print("  min {:.2f} | p10 {:.2f} | p25 {:.2f} | median {:.2f} | p75 {:.2f} | p90 {:.2f} | max {:.2f}"
          .format(*q))
    bins = np.arange(0.0, 1.05, 0.05)
    counts, _ = np.histogram(values, bins=bins)
    top = max(counts.max(), 1)
    for lo, c in zip(bins[:-1], counts):
        if c == 0 and not (cfg["drop_below"] - 0.1 <= lo <= cfg["split_below"] + 0.1):
            continue
        mark = " <- drop" if lo < cfg["drop_below"] else (" <- split zone" if lo < cfg["split_below"] else "")
        print(f"  {lo:.2f}-{lo + 0.05:.2f} {'#' * round(30 * c / top):<30} {c}{mark}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--column", default="headline")
    p.add_argument("--config", type=Path, default=None)
    args = p.parse_args()
    cfg = load_config(args.config)["coherence"]

    stories = pd.read_csv(args.in_dir / "stories.csv")
    emb = np.load(args.in_dir / "embeddings.npy")[stories["leader_row"].to_numpy()]
    w = stories["dup_count"].to_numpy(dtype=float)

    pieces = []  # (parent_id, indices)
    n_split = 0
    for cid, g in stories[stories["cluster_id"] >= 0].groupby("cluster_id"):
        parts = split_recursive(g.index.to_numpy(), emb, w, cfg)
        n_split += len(parts) > 1
        pieces += [(cid, part) for part in parts]

    cohs = np.array([coherence(emb[i], w[i]) for _, i in pieces])
    print_distribution(cohs, cfg)

    new_ids = np.full(len(stories), -1)
    rows, dropped = [], []
    for (parent, idx), coh in zip(pieces, cohs):
        g = stories.loc[idx].sort_values("dup_count", ascending=False)
        if coh < cfg["drop_below"]:
            dropped.append(f"{coh:.2f}  {g[args.column].iloc[0]}")
            continue
        cid = len(rows)
        new_ids[idx] = cid
        rows.append({"cluster_id": cid, "parent_id": parent, "n_stories": len(idx),
                     "coherence": round(coh, 3), "examples": " || ".join(g[args.column].head(3)),
                     "_text": " ".join(g[args.column])})

    stories["cluster_id"] = new_ids
    clusters = pd.DataFrame(rows, columns=["cluster_id", "parent_id", "n_stories", "coherence", "examples", "_text"])
    if len(clusters):
        clusters.insert(2, "keywords", cluster_keywords(clusters["_text"].tolist()))
    clusters = clusters.drop(columns="_text")

    stories.to_csv(args.in_dir / "stories.csv", index=False)
    clusters.to_csv(args.in_dir / "clusters.csv", index=False)

    n_parents = len({p for p, _ in pieces})
    print(f"\n{n_parents} clusters -> {n_split} split -> {len(pieces)} pieces -> "
          f"{len(dropped)} dropped (< {cfg['drop_below']}) -> {len(clusters)} kept")
    for d in dropped:
        print(f"  dropped: {d}")


if __name__ == "__main__":
    main()
