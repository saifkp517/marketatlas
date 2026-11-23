#!/usr/bin/env python3
"""Step 7: write a plain-language report of the ranked topics. No LLM calls.

Every metric is translated into a labelled fact using the bands in
config.toml [summary] (deterministic, testable): e.g. velocity +2.47 becomes
"SURGING: roughly 12x its earlier slice of the news". Each topic is listed with
its labels and representative headlines.

Usage:
    python write_report.py --in-dir out

Reads (in --in-dir):   representatives.json, clusters.csv, headlines.csv, stories.csv
Writes (in --in-dir):  report.md
"""
import argparse
import json
import math
import sys
from pathlib import Path

import pandas as pd

from coherence import load_config

# ---------- metrics -> plain language ----------

def coverage_label(size: int, n_sources: int, s: dict) -> str:
    spread = n_sources / size if size else 0
    if n_sources < s["min_outlets"] or spread < s["spread_concentrated"]:
        kind = "CONCENTRATED: a few outlets repeating themselves"
    elif spread >= s["spread_wide"]:
        kind = "WIDE: many independent outlets"
    else:
        kind = "MODERATE"
    return f"{size} headlines from {n_sources} different outlets ({kind})"


def momentum_label(velocity: float, s: dict) -> str:
    if velocity == 0:
        return "STEADY: holding about the same slice of the news as earlier in the window"
    mult = math.exp(velocity)
    if mult >= s["momentum_surging"]:
        return f"SURGING: roughly {mult:.0f}x its earlier slice of the news"
    if mult > 1:
        return f"RISING: roughly {mult:.1f}x its earlier slice of the news"
    if mult <= s["momentum_fading_fast"]:
        return f"FADING FAST: down to roughly {mult:.0%} of its earlier slice of the news"
    return f"FADING: down to roughly {mult:.0%} of its earlier slice of the news"


def focus_label(coh: float, s: dict) -> str:
    if coh >= s["focus_tight"]:
        return "TIGHT: headlines are all about one specific event"
    if coh >= s["focus_focused"]:
        return "FOCUSED: one story, covered from a few angles"
    return "BROAD: an ongoing story covered from many angles"


def freshness_label(hours: float) -> str:
    if hours < 1:
        return "typical headline is under an hour old"
    if hours < 36:
        return f"typical headline is about {hours:.0f} hours old"
    return f"typical headline is about {hours / 24:.0f} days old"


# ---------- report ----------

def run_context(in_dir: Path) -> str:
    h = pd.read_csv(in_dir / "headlines.csv")
    s = pd.read_csv(in_dir / "stories.csv")
    ts = pd.to_datetime(h.get("timestamp"), utc=True, errors="coerce", format="mixed").dropna()
    span = (ts.max() - ts.min()).total_seconds() / 3600 if len(ts) else 0
    noise = s.loc[s["cluster_id"] < 0, "dup_count"].sum()
    n_topics = s.loc[s["cluster_id"] >= 0, "cluster_id"].nunique()
    return (f"This run: {len(h):,} headlines over about {span:.0f} hours, merged into {len(s):,} stories, "
            f"grouped into {n_topics} topics; {noise:,} headlines were discarded as off-topic noise.")


def md_escape(text: str) -> str:
    """Escape characters that real headlines can contain but Markdown treats as syntax."""
    for ch in "\\`*_[]<>#|":
        text = text.replace(ch, "\\" + ch)
    return text


def build_report(reps: list[dict], clusters: pd.DataFrame, context: str, bands: dict) -> str:
    c = clusters.set_index("cluster_id")
    out = ["# News report", "", f"_{context}_", "", f"Top {len(reps)} topics, ranked.", ""]
    for r in reps:
        row = c.loc[r["cluster_id"]]
        out += [
            f"## {r['rank']}. {md_escape(r['keywords'])}",
            "",
            f"- **Coverage:** {coverage_label(int(row['size']), int(row['n_sources']), bands)}",
            f"- **Momentum:** {momentum_label(float(row['velocity_raw']), bands)}",
            f"- **Focus:** {focus_label(float(row['coherence_raw']), bands)}",
            f"- **Freshness:** {freshness_label(float(row['median_hours_ago']))}",
            "",
            "**Representative headlines**",
            "",
            *[f"- {md_escape(h['text'])} _({', '.join(h['sources'])})_" for h in r["headlines"]],
            "",
        ]
    return "\n".join(out)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--in-dir", type=Path, default=Path("out"))
    p.add_argument("--config", type=Path, default=None)
    args = p.parse_args()
    bands = load_config(args.config)["summary"]

    reps = json.loads((args.in_dir / "representatives.json").read_text())
    if not reps:
        sys.exit("No topics in representatives.json.")
    clusters = pd.read_csv(args.in_dir / "clusters.csv")
    context = run_context(args.in_dir)
    report = build_report(reps, clusters, context, bands)
    (args.in_dir / "report.md").write_text(report)
    print(f"Report written to {args.in_dir}/report.md ({len(reps)} topics)")

if __name__ == "__main__":
    main()
