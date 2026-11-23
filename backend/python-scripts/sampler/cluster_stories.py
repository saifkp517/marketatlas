#!/usr/bin/env python3
"""Step 3: cluster deduplicated stories into topics with UMAP + HDBSCAN.

UMAP reduces the 384-dim embeddings to a few dimensions (default 5), which
HDBSCAN clusters far better than raw high-dim vectors. HDBSCAN picks the
number of clusters itself and labels outliers as noise (cluster_id = -1).

Each cluster gets a keyword label from class-based TF-IDF (words that are
frequent in this cluster but rare in the others).

This step only clusters. Size, sources, velocity and the final order are the
ranking step's job.

Usage:
    python cluster_stories.py --in-dir out
    python cluster_stories.py --in-dir out --min-cluster-size 2   # tiny mock data

Reads (in --in-dir):   stories.csv, embeddings.npy (rows picked via leader_row)
Writes (in --in-dir):  stories.csv   (adds cluster_id column)
                       clusters.csv  (cluster_id, keywords, n_stories, examples)
"""
import argparse
from pathlib import Path

import numpy as np
import pandas as pd
import umap
from sklearn.cluster import HDBSCAN

from coherence import cluster_keywords


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--column", default="headline")
    p.add_argument("--n-components", type=int, default=5, help="UMAP output dims (5-10 works well)")
    p.add_argument("--n-neighbors", type=int, default=15, help="UMAP neighbourhood size")
    p.add_argument("--min-cluster-size", type=int, default=5, help="smallest group HDBSCAN calls a cluster")
    p.add_argument("--min-samples", type=int, default=None, help="higher = more conservative, more noise")
    p.add_argument("--keywords", type=int, default=5)
    p.add_argument("--seed", type=int, default=42)
    args = p.parse_args()

    stories = pd.read_csv(args.in_dir / "stories.csv")
    emb = np.load(args.in_dir / "embeddings.npy")[stories["leader_row"].to_numpy()]
    n = len(stories)
    if n < 4:
        raise SystemExit(f"Only {n} stories; need more to cluster.")

    reducer = umap.UMAP(
        n_components=min(args.n_components, n - 2),
        n_neighbors=min(args.n_neighbors, n - 1),
        min_dist=0.0,  # pack clusters tightly; better for clustering than for plotting
        metric="cosine",  # matches how the embeddings were built
        random_state=args.seed,
    )
    reduced = reducer.fit_transform(emb)

    labels = HDBSCAN(
        min_cluster_size=args.min_cluster_size,
        min_samples=args.min_samples,
    ).fit_predict(reduced)
    stories["cluster_id"] = labels

    rows = []
    for cid, g in stories[stories["cluster_id"] >= 0].groupby("cluster_id"):
        g = g.sort_values("dup_count", ascending=False)
        rows.append({
            "cluster_id": cid,
            "n_stories": len(g),
            "examples": " || ".join(g[args.column].head(3)),
            "_text": " ".join(g[args.column]),
        })
    clusters = pd.DataFrame(rows, columns=["cluster_id", "n_stories", "examples", "_text"])
    if len(clusters):
        clusters.insert(1, "keywords", cluster_keywords(clusters["_text"].tolist(), args.keywords))
    clusters = clusters.drop(columns="_text")

    stories.to_csv(args.in_dir / "stories.csv", index=False)
    clusters.to_csv(args.in_dir / "clusters.csv", index=False)

    n_noise = int((labels == -1).sum())
    print(f"{n:,} stories -> {len(clusters):,} clusters, {n_noise:,} noise ({n_noise / n:.0%})")


if __name__ == "__main__":
    main()
