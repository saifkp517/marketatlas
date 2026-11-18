#!/usr/bin/env python3
"""One-off discovery over a day of raw GKG files (re-downloaded, not stored).

Outputs (JSON in reports/):
  - feature_ids: distinct (name, type, country, adm1, lat, lon, featureID) GDELT
    assigns to locations whose fullname matches a zone name/alias.
  - theme_freq: how often each configured theme pattern matches in the full
    day (all rows, not just our filtered ones), plus counts of all themes.

Usage: python tools/discover.py --date 2026-11-14 [--feeds en,tr] [--workers 4]
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import classify as C  # noqa: E402
import ingest as I  # noqa: E402


def scan(url: str):
    R = I.rules()
    feats, themes = Counter(), Counter()
    try:
        data = I.http_get(url)
    except Exception as e:
        return url, None, None, str(e)
    for line in I.iter_lines(data):
        cols = line.rstrip("\n").split("\t")
        if len(cols) < C.N_COLS:
            continue
        for t in set(C.parse_offset_list(cols[C.C_V2THEMES])):
            themes[t] += 1
        if R.all_name_re.search(cols[C.C_V2LOCATIONS]):
            for loc in C.parse_locations(cols[C.C_V2LOCATIONS]):
                if R.all_name_re.search(loc["name"]):
                    feats[(loc["name"], loc["type"], loc["cc"], loc["adm1"],
                           loc["lat"], loc["lon"], loc["feature_id"])] += 1
    return url, feats, themes, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--date", required=True)
    ap.add_argument("--feeds", default="en,tr")
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    d = datetime.strptime(a.date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    urls = I.expected_urls(d, d + timedelta(days=1) - timedelta(minutes=15), a.feeds.split(","))
    feats, themes, errors = Counter(), Counter(), []
    with ProcessPoolExecutor(a.workers) as ex:
        for url, f, t, err in ex.map(scan, urls):
            if err:
                errors.append((url, err))
                continue
            feats.update(f)
            themes.update(t)

    R = I.rules()
    out_dir = I.PROJECT / "reports"
    out_dir.mkdir(exist_ok=True)
    # feature ids
    rows = [dict(zip(["name", "type", "cc", "adm1", "lat", "lon", "feature_id"], k), count=v)
            for k, v in feats.most_common()]
    for r in rows:
        r["zones"] = [z.zone_id for z in R.zones if z.name_re and z.name_re.search(r["name"])]
    (out_dir / f"feature_ids_{a.date}.json").write_text(json.dumps(rows, indent=1))
    # theme pattern frequencies
    import yaml
    mk = yaml.safe_load(open(I.PROJECT / "config" / "markets.yaml"))
    pat_rows = []
    for b, cfg in mk["buckets"].items():
        excl = cfg.get("themes_exclude") or []
        for p in (cfg.get("themes") or []) + (cfg.get("themes_need_keyword") or []):
            hits = {t: c for t, c in themes.items()
                    if fnmatch.fnmatchcase(t, p) and not any(fnmatch.fnmatchcase(t, e) for e in excl)}
            pat_rows.append({"bucket": b, "pattern": p, "distinct_codes": len(hits),
                             "docs": sum(hits.values()),
                             "top": sorted(hits.items(), key=lambda x: -x[1])[:8]})
    (out_dir / f"theme_freq_{a.date}.json").write_text(json.dumps(
        {"files": len(urls) - len(errors), "errors": errors, "patterns": pat_rows,
         "all_themes_top300": themes.most_common(300)}, indent=1))
    print(f"files ok={len(urls) - len(errors)} errors={len(errors)}; "
          f"{len(rows)} distinct location tuples; {len(themes)} distinct themes")


if __name__ == "__main__":
    main()
