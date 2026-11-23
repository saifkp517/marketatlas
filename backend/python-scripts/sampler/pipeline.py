#!/usr/bin/env python3
"""Run the full headline pipeline:
    1 embed -> 2 dedupe -> 3 cluster -> 4 split -> 4b merge -> 5 rank -> 6 representatives
-> 7 report. Steps 4-7 read config.toml. No LLM calls.

Calls the step scripts in order. After dedupe it counts the stories and
sets HDBSCAN's min_cluster_size from that, since the input size (e.g. a GKG
pull) isn't known in advance:

    min_cluster_size = clamp(round(n_stories * frac), min, max)

With the defaults (frac=0.005, min=2, max=100):
    30 stories -> 2     1,000 -> 5     9,000 -> 45     50,000 -> 100

Usage:
    python pipeline.py headlines.csv
    python pipeline.py gkg.csv --column title --out-dir runs/2026-11-13
    python pipeline.py headlines.csv --min-cluster-size 10   # skip the auto rule
"""
import argparse
import subprocess
import sys
import time
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent


def run(step: str, *args: str) -> None:
    cmd = [sys.executable, str(HERE / step), *args]
    print(f"\n=== {step} ===", flush=True)
    start = time.perf_counter()
    subprocess.run(cmd, check=True)
    print(f"--- {step} done in {time.perf_counter() - start:.1f}s", flush=True)


def auto_min_cluster_size(n: int, frac: float, lo: int, hi: int) -> int:
    return max(lo, min(hi, round(n * frac)))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", type=Path, help="headlines file (CSV / JSON / JSONL / Parquet / TXT)")
    p.add_argument("--column", default="headline")
    p.add_argument("--source-column", default="source")
    p.add_argument("--time-column", default="timestamp")
    p.add_argument("--window-hours", type=float, default=None,
                   help="velocity window ending at newest headline (default: whole run span)")
    p.add_argument("--out-dir", type=Path, default=Path("out"))
    p.add_argument("--dedupe-threshold", type=float, default=0.9)
    p.add_argument("--min-cluster-size", type=int, default=None, help="fixed value; overrides the auto rule")
    p.add_argument("--mcs-frac", type=float, default=0.005, help="auto rule: fraction of stories")
    p.add_argument("--mcs-min", type=int, default=2)
    p.add_argument("--mcs-max", type=int, default=100)
    p.add_argument("--n-components", type=int, default=5)
    p.add_argument("--min-samples", type=int, default=None, help="HDBSCAN min_samples (higher = stricter)")
    p.add_argument("--config", type=Path, default=None, help="default: config.toml next to this script")
    args = p.parse_args()

    out = str(args.out_dir)
    try:
        run("embed_headlines.py", str(args.input), "--column", args.column, "--out-dir", out)
        run("dedupe_headlines.py", "--in-dir", out, "--column", args.column,
            "--source-column", args.source_column, "--threshold", str(args.dedupe_threshold))

        n_stories = len(pd.read_csv(args.out_dir / "stories.csv"))
        if args.min_cluster_size is not None:
            mcs = args.min_cluster_size
            print(f"\nmin_cluster_size = {mcs} (fixed)")
        else:
            mcs = auto_min_cluster_size(n_stories, args.mcs_frac, args.mcs_min, args.mcs_max)
            print(f"\nmin_cluster_size = {mcs} (auto: {n_stories:,} stories x {args.mcs_frac}, "
                  f"clamped to [{args.mcs_min}, {args.mcs_max}])")

        run("cluster_stories.py", "--in-dir", out, "--column", args.column,
            "--min-cluster-size", str(mcs), "--n-components", str(args.n_components),
            *(["--min-samples", str(args.min_samples)] if args.min_samples else []))

        cfg = ["--config", str(args.config)] if args.config else []
        run("split_clusters.py", "--in-dir", out, "--column", args.column, *cfg)
        run("merge_clusters.py", "--in-dir", out, "--column", args.column, *cfg)

        rank_args = ["--in-dir", out, "--time-column", args.time_column, *cfg]
        if args.window_hours:
            rank_args += ["--window-hours", str(args.window_hours)]
        run("rank_clusters.py", *rank_args)
        run("pick_representatives.py", "--in-dir", out, "--column", args.column, *cfg)
        run("write_report.py", "--in-dir", out, *cfg)
    except subprocess.CalledProcessError as e:
        sys.exit(f"\nPipeline failed at {Path(e.cmd[1]).name} (exit {e.returncode})")

    print(f"\nDone. Ranked topics in {args.out_dir}/clusters.csv, "
          f"report in {args.out_dir}/report.md")


if __name__ == "__main__":
    main()
