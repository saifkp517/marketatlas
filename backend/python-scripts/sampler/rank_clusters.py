#!/usr/bin/env python3
"""Step 5: score and rank clusters. No LLM calls.

Four terms per cluster (noise excluded):
    sources    log(distinct outlets), the UNION of the stories' source sets
    size       log(sum of dup_count)
    velocity   log(recent_share / previous_share), where each share is the
               cluster's slice of ALL headlines in that half of the window,
               add-one smoothed:  (count + 1) / (half_total + n_clusters).
               Relative to the whole news flow, so a busy day doesn't make
               everything look like it's surging.
    coherence  from step 4 (weighted mean cosine to the centroid)

Velocity inside +/- velocity_dead_zone is set to 0, so steady stories are
neutral and only genuine surges/fades move the ranking.

Each term is clipped at its clip_pct / (100 - clip_pct) percentiles across
clusters, then min-max scaled to 0..1, then:
    score = w_sources*sources + w_size*size + w_velocity*velocity + w_coherence*coherence

Weights and top_n come from config.toml. Scores are comparable within a run
only, not across runs.

Velocity needs every raw timestamp, so headlines join to stories on story_id.

Reads (in --in-dir):   headlines.csv, stories.csv, clusters.csv
Writes (in --in-dir):  clusters.csv (raw + normalized terms, score, sorted by rank)
"""
import argparse
from pathlib import Path

import numpy as np
import pandas as pd

from coherence import load_config

TERMS = ["sources", "size", "velocity", "coherence"]


def size_and_sources(stories: pd.DataFrame) -> pd.DataFrame:
    s = stories[stories["cluster_id"] >= 0]
    g = s.groupby("cluster_id")
    sources = g["sources"].agg(lambda col: sorted(set("|".join(col.astype(str)).split("|"))))
    return pd.DataFrame({
        "size": g["dup_count"].sum(),
        "n_sources": sources.map(len),
        "sources_list": sources.map("|".join),
    })


def time_signals(headlines: pd.DataFrame, stories: pd.DataFrame,
                 time_col: str, window_hours: float) -> pd.DataFrame:
    ts = pd.to_datetime(headlines[time_col], utc=True, errors="coerce", format="mixed")
    bad = int(ts.isna().sum())
    if bad:
        print(f"WARNING: {bad} headlines have unparseable '{time_col}' and are ignored for time signals")
    h = headlines.assign(ts=ts).dropna(subset=["ts"])
    if len(h) and (h["ts"].dt.floor("D") == h["ts"]).all():
        print("WARNING: every timestamp is midnight (dates only?); velocity will be coarse")

    end = h["ts"].max()
    start = end - pd.Timedelta(hours=window_hours) if window_hours else h["ts"].min()
    mid = start + (end - start) / 2
    print(f"Time window: {start:%Y-%m-%d %H:%M} -> {end:%Y-%m-%d %H:%M} UTC, split at {mid:%Y-%m-%d %H:%M}")

    # Totals use ALL headlines in the window (noise included): the whole news flow.
    win = h[h["ts"] >= start]
    total_recent = int((win["ts"] >= mid).sum())
    total_prev = int((win["ts"] < mid).sum())

    h = h.merge(stories[["story_id", "cluster_id"]], on="story_id")
    h = h[h["cluster_id"] >= 0]
    win = h[h["ts"] >= start]
    recent = (win["ts"] >= mid).groupby(win["cluster_id"]).sum()
    prev = (win["ts"] < mid).groupby(win["cluster_id"]).sum()
    median = h.groupby("cluster_id")["ts"].median()

    out = pd.DataFrame({"recent": recent, "previous": prev}).reindex(median.index).fillna(0).astype(int)
    k = len(out)
    out["velocity"] = np.log(((out["recent"] + 1) / (total_recent + k))
                             / ((out["previous"] + 1) / (total_prev + k)))
    out["median_hours_ago"] = ((end - median).dt.total_seconds() / 3600).round(1)
    return out


def clipped_minmax(s: pd.Series, clip_pct: float) -> pd.Series:
    """Cap at the clip_pct / (100 - clip_pct) percentiles, then scale to 0..1.
    The cap stops one giant outlier squashing everyone else; min-max keeps
    magnitude (a big surge stays big). Constant term -> 0."""
    lo, hi = np.percentile(s, [clip_pct, 100 - clip_pct])
    if hi <= lo:
        return s * 0.0
    return (s.clip(lo, hi) - lo) / (hi - lo)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--time-column", default="timestamp")
    p.add_argument("--window-hours", type=float, default=None, help="overrides config [ranking].window_hours")
    p.add_argument("--config", type=Path, default=None)
    args = p.parse_args()
    cfg = load_config(args.config)
    weights, top_n = cfg["weights"], cfg["output"]["top_n"]
    dead_zone = cfg["ranking"].get("velocity_dead_zone", 0.0)
    clip_pct = cfg["ranking"].get("clip_pct", 5)
    window = args.window_hours if args.window_hours is not None else cfg["ranking"]["window_hours"]

    headlines = pd.read_csv(args.in_dir / "headlines.csv")
    stories = pd.read_csv(args.in_dir / "stories.csv")
    clusters = pd.read_csv(args.in_dir / "clusters.csv")
    if args.time_column not in headlines.columns:
        raise SystemExit(f"No '{args.time_column}' column in headlines. Available: {list(headlines.columns)}")
    if clusters.empty:
        raise SystemExit("No clusters to rank.")

    if "coherence" not in clusters.columns:  # re-running on an already-ranked file
        clusters = clusters.rename(columns={"coherence_raw": "coherence"})
    base = ["cluster_id", "parent_id", "keywords", "n_stories", "coherence", "examples"]
    c = clusters[base].set_index("cluster_id")
    c = c.join(size_and_sources(stories)).join(time_signals(headlines, stories, args.time_column, window))

    raw = pd.DataFrame({
        "sources": np.log(c["n_sources"]),
        "size": np.log(c["size"]),
        "velocity": c["velocity"].where(c["velocity"].abs() >= dead_zone, 0.0),
        "coherence": c["coherence"],
    })
    c["score"] = 0.0
    for t in TERMS:
        c[f"{t}_raw"] = raw[t].round(3)
        c[f"{t}_norm"] = clipped_minmax(raw[t], clip_pct).round(3)
        c["score"] += weights[t] * c[f"{t}_norm"]
    c["score"] = c["score"].round(3)

    c = c.sort_values("score", ascending=False).reset_index()
    c.insert(0, "rank", range(1, len(c) + 1))
    cols = (["rank", "cluster_id", "parent_id", "score", "keywords", "size", "n_sources",
             "recent", "previous", "median_hours_ago", "n_stories"]
            + [f"{t}_{k}" for t in TERMS for k in ("raw", "norm")]
            + ["examples", "sources_list"])
    c[cols].to_csv(args.in_dir / "clusters.csv", index=False)

    w = " ".join(f"{t}={weights[t]}" for t in TERMS)
    print(f"\nTop {min(top_n, len(c))} of {len(c)} clusters   (each term: raw / normalized)   weights: {w}")
    print(f"{'rank':>4} {'score':>5} | {'sources':>11} | {'size':>11} | {'velocity':>12} | {'coherence':>11} | keywords")
    for _, r in c.head(top_n).iterrows():
        print(f"{r['rank']:>4} {r['score']:>5.2f} | "
              f"{r['n_sources']:>4} {r['sources_norm']:>6.2f} | "
              f"{r['size']:>4} {r['size_norm']:>6.2f} | "
              f"{r['velocity_raw']:>+5.2f} {r['velocity_norm']:>6.2f} | "
              f"{r['coherence_raw']:>4.2f} {r['coherence_norm']:>6.2f} | {r['keywords']}")


if __name__ == "__main__":
    main()
