"""Read-only helpers for looking inside a finished sampler run. No FastAPI here.

Functions take a run folder (runs/<run_id>/, with out/ inside) and return plain
dicts / numpy arrays, so tests and notebooks can call them directly.

(Not called inspect.py: that would shadow the standard library's `inspect`
module, because this folder is first on sys.path.)

Cluster centroid = coherence.centroid(leader embeddings, dup_count weights),
the same definition coherence and representatives use. Cosine similarity of two
centroids is their dot product; distance = 1 - similarity.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
import pandas as pd

from coherence import centroid, similarities

ROUND = 4


@dataclass
class Run:
    out: Path
    clusters: pd.DataFrame   # clusters.csv, already in rank order
    stories: pd.DataFrame    # stories.csv
    emb: np.ndarray          # embeddings.npy, L2-normalized, one row per input headline


@lru_cache(maxsize=4)
def _load(out: str, mtime: float) -> Run:
    d = Path(out)
    return Run(d, pd.read_csv(d / "clusters.csv"), pd.read_csv(d / "stories.csv"), np.load(d / "embeddings.npy"))


def load_run(run_dir: Path) -> Run:
    """Cached, keyed on embeddings.npy's mtime so a forced re-run is picked up. Don't mutate."""
    out = Path(run_dir) / "out"
    return _load(str(out), (out / "embeddings.npy").stat().st_mtime)


def _members(run: Run, cluster_id: int) -> pd.DataFrame:
    return run.stories[run.stories["cluster_id"] == cluster_id]


def _centroid_of(run: Run, cluster_id: int) -> np.ndarray:
    m = _members(run, cluster_id)
    return centroid(run.emb[m["leader_row"].to_numpy()], m["dup_count"].to_numpy(dtype=float))


def _top_ids(run: Run, top: int) -> list[int]:
    return [int(c) for c in run.clusters["cluster_id"].head(top)]


def _similarity(run: Run, ids: list[int]) -> np.ndarray:
    c = np.vstack([_centroid_of(run, i) for i in ids])
    sim = np.clip(c @ c.T, -1.0, 1.0)
    return (sim + sim.T) / 2  # exactly symmetric


def _label(cl: pd.DataFrame, cid: int) -> str:
    return ", ".join(str(cl.loc[cid, "keywords"]).split(", ")[:3])


def _top_headlines(run: Run, cluster_id: int, n: int) -> list[str]:
    """The n stories closest to the cluster's centroid: what the cluster is about."""
    m = _members(run, cluster_id)
    sims = similarities(run.emb[m["leader_row"].to_numpy()], m["dup_count"].to_numpy(dtype=float))
    return [str(h) for h in m["headline"].to_numpy()[np.argsort(-sims)[:n]]]


def close_groups(run: Run, max_distance: float, headlines: int = 3) -> dict:
    """Every cluster (not just the top ranked) compared with every other. Pairs whose centroid
    distance is <= max_distance are linked; linked clusters form a group (A~B and B~C -> one group),
    so each group is a candidate merge. Clusters with no close neighbour are left out."""
    ids = [int(c) for c in run.clusters["cluster_id"]]
    dist = 1.0 - _similarity(run, ids)
    cl = run.clusters.set_index("cluster_id")

    parent = list(range(len(ids)))  # union-find over linked pairs
    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    links = []
    for i, j in zip(*np.triu_indices(len(ids), k=1)):
        d = max(float(dist[i, j]), 0.0)
        if d <= max_distance:
            links.append((i, j, d))
            parent[root(i)] = root(j)

    groups: dict[int, dict] = {}
    for i, j, d in links:
        g = groups.setdefault(root(i), {"members": set(), "pairs": []})
        g["members"].update((i, j))
        g["pairs"].append({"a": ids[i], "b": ids[j], "distance": round(d, ROUND), "similarity": round(1 - d, ROUND)})

    out = []
    for g in groups.values():
        members = sorted(g["members"], key=lambda k: int(cl.loc[ids[k], "rank"]))
        out.append({
            "n_clusters": len(members),
            "closest": min(p["distance"] for p in g["pairs"]),
            "clusters": [{"cluster_id": ids[k], "rank": int(cl.loc[ids[k], "rank"]),
                          "size": int(cl.loc[ids[k], "size"]), "keywords": _label(cl, ids[k]),
                          "headlines": _top_headlines(run, ids[k], headlines)} for k in members],
            "pairs": sorted(g["pairs"], key=lambda p: p["distance"]),
        })
    out.sort(key=lambda g: g["closest"])
    return {"max_distance": max_distance, "n_clusters_compared": len(ids),
            "n_groups": len(out), "groups": out}


def cluster_detail(run: Run, cluster_id: int) -> dict | None:
    row = run.clusters[run.clusters["cluster_id"] == cluster_id]
    if row.empty:
        return None
    m = _members(run, cluster_id)
    sims = similarities(run.emb[m["leader_row"].to_numpy()], m["dup_count"].to_numpy(dtype=float))
    stories = pd.DataFrame({
        "story_id": m["story_id"].to_numpy(), "headline": m["headline"].to_numpy(),
        "dup_count": m["dup_count"].to_numpy(), "n_sources": m["n_sources"].to_numpy(),
        "similarity_to_centroid": np.round(sims, ROUND),
    }).sort_values("similarity_to_centroid", ascending=False)
    reps_file = run.out / "representatives.json"
    reps = []
    if reps_file.exists():
        reps = next((r["headlines"] for r in json.loads(reps_file.read_text())
                     if r["cluster_id"] == cluster_id), [])
    return {"cluster": json.loads(row.iloc[[0]].to_json(orient="records"))[0],  # NaN -> null
            "stories": json.loads(stories.to_json(orient="records")),
            "representatives": reps}


def noise(run: Run, limit: int = 100) -> dict:
    n = run.stories[run.stories["cluster_id"] < 0]
    cols = ["story_id", "headline", "dup_count", "n_sources"]
    return {"total": int(len(n)), "stories": json.loads(n.head(limit)[cols].to_json(orient="records"))}


def list_runs(runs_dir: Path) -> list[dict]:
    out = []
    for f in Path(runs_dir).glob("*/state.json"):
        st = json.loads(f.read_text())
        out.append({"run_id": f.parent.name, "status": st.get("status"), "created_at": st.get("created_at"),
                    "n_input": st.get("n_input"), "n_stories": st.get("n_stories")})
    return sorted(out, key=lambda r: r["created_at"] or "", reverse=True)
