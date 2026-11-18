#!/usr/bin/env python3
"""Step 6: pick representative headlines for the top-ranked clusters. No LLM calls.

For each of the top_n clusters, rank its stories by cosine similarity to the
cluster centroid (same centroid as coherence.py), then pick greedily: take the
closest story that brings at least one NEW outlet, so the LLM doesn't get five
Reuters rewrites. If that runs out, fill with the next closest. Members below
coherence.drop_below similarity (strays HDBSCAN pulled in) are never picked.

Reads (in --in-dir):   stories.csv, clusters.csv (ranked), embeddings.npy
Writes (in --in-dir):  representatives.json  (input for step 7)
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from coherence import load_config, similarities


def pick(g: pd.DataFrame, sims: np.ndarray, n: int, floor: float) -> list[int]:
    # Strays below the floor never qualify, even if they bring a new outlet.
    order = [i for i in np.argsort(-sims) if sims[i] >= floor] or list(np.argsort(-sims))[:1]
    chosen, seen = [], set()
    for i in order:
        srcs = set(str(g["sources"].iloc[i]).split("|"))
        if srcs - seen:
            chosen.append(i)
            seen |= srcs
        if len(chosen) == n:
            break
    chosen += [i for i in order if i not in chosen][: n - len(chosen)]
    return sorted(chosen, key=lambda i: -sims[i])


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--column", default="headline")
    p.add_argument("--config", type=Path, default=None)
    args = p.parse_args()
    cfg = load_config(args.config)
    out_cfg, floor = cfg["output"], cfg["coherence"]["drop_below"]

    stories = pd.read_csv(args.in_dir / "stories.csv")
    clusters = pd.read_csv(args.in_dir / "clusters.csv").head(out_cfg["top_n"])
    emb_all = np.load(args.in_dir / "embeddings.npy")

    result = []
    for _, c in clusters.iterrows():
        g = stories[stories["cluster_id"] == c["cluster_id"]].reset_index(drop=True)
        emb = emb_all[g["leader_row"].to_numpy()]
        sims = similarities(emb, g["dup_count"].to_numpy(dtype=float))
        result.append({
            "rank": int(c["rank"]),
            "cluster_id": int(c["cluster_id"]),
            "score": float(c["score"]),
            "keywords": c["keywords"],
            "size": int(c["size"]),
            "n_sources": int(c["n_sources"]),
            "headlines": [{"text": g[args.column].iloc[i],
                           "sources": g["sources"].iloc[i].split("|"),
                           "dup_count": int(g["dup_count"].iloc[i]),
                           "similarity": round(float(sims[i]), 3)}
                          for i in pick(g, sims, out_cfg["representatives"], floor)],
        })

    (args.in_dir / "representatives.json").write_text(json.dumps(result, indent=2))
    print(f"Picked representatives for {len(result)} clusters -> {args.in_dir}/representatives.json")
    for r in result[:5]:
        print(f"  #{r['rank']} {r['keywords']}")
        for h in r["headlines"]:
            print(f"      {h['similarity']:.2f}  {h['text']}  [{', '.join(h['sources'])}]")


if __name__ == "__main__":
    main()
