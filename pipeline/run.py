#!/usr/bin/env python3
"""Run the pipeline: source API -> sampler API -> fetch article text -> store.

    pipeline/.venv/bin/python pipeline/run.py                      # last 24 h
    pipeline/.venv/bin/python pipeline/run.py --hours 6 --top-n 5
    pipeline/.venv/bin/python pipeline/run.py --start 2026-11-14T00:00:00Z --end 2026-11-15T00:00:00Z
    pipeline/.venv/bin/python pipeline/run.py --no-fetch           # stop after clustering (still stores clusters)

Needs both services up: pipeline/services.sh start. It talks to them over HTTP only.
Exit codes: 0 ok (or skipped for too few articles), 1 failed, 2 a service is unreachable, 3 another run is active.
"""
from __future__ import annotations

import argparse
import fcntl
import logging
import sys
import time
import tomllib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from articles import Fetcher, candidate_ids, url_hash  # noqa: E402
from clients import SamplerClient, ServiceError, SourceClient  # noqa: E402
from store import Store  # noqa: E402

log = logging.getLogger("pipeline")


def floor15(dt: datetime) -> datetime:
    return dt.replace(minute=dt.minute - dt.minute % 15, second=0, microsecond=0)


def parse_dt(s: str) -> datetime:
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d.replace(tzinfo=timezone.utc) if d.tzinfo is None else d.astimezone(timezone.utc)


def iso(d: datetime) -> str:
    return d.strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch_cluster(fetcher: Fetcher, cluster: dict, by_id: dict, cached: dict, cfg: dict, run_id: str) -> list[dict]:
    """Try candidate articles until `per_cluster` succeed or `max_attempts` are used."""
    rows, ok, attempts = [], 0, 0
    for aid in candidate_ids(cluster, by_id):
        if ok >= cfg["per_cluster"] or attempts >= cfg["max_attempts"]:
            break
        a = by_id[aid]
        h = url_hash(a["url"])
        if h in cached:  # fetched in an earlier run: reuse the text
            c = cached[h]
            res = {k: c.get(k) for k in ("title", "text", "published", "n_chars", "fetched_at")}
            res.update(status="ok", reason=None, reused=True)
        else:
            res = {**fetcher.fetch(a["url"]), "reused": False}
            attempts += 1
        ok += res["status"] == "ok"
        rows.append({
            "run_id": run_id, "cluster_id": cluster["cluster_id"], "url_hash": h, "url": a["url"],
            "gkg_record_id": aid, "source": a.get("source"), "headline": a.get("title"),
            "headline_ts": parse_dt(a["ts"]), "status": "ok" if res["status"] == "ok" else "failed",
            "reason": res["reason"], "title": res["title"], "text": res["text"],
            "published": res["published"], "n_chars": res["n_chars"] or 0,
            "fetched_at": res["fetched_at"], "reused": res["reused"],
        })
    return rows


def load_config(config_path: Path | None = None) -> tuple[dict, Store]:
    cfg = tomllib.loads((config_path or HERE / "config.toml").read_text())
    store_dir = Path(cfg["storage"]["dir"])
    return cfg, Store(store_dir if store_dir.is_absolute() else HERE / store_dir)


def resolve_run(cfg: dict, hours: float | None = None, start: str | None = None, end: str | None = None,
                top_n: int | None = None, run_id: str | None = None) -> dict:
    """Window + ids exactly as the CLI has always derived them."""
    end_dt = parse_dt(end) if end else floor15(datetime.now(timezone.utc))
    start_dt = parse_dt(start) if start else end_dt - timedelta(hours=hours or cfg["window"]["hours"])
    h = round((end_dt - start_dt).total_seconds() / 3600, 2)
    return {"start": start_dt, "end": end_dt, "hours": h,
            "run_id": run_id or f"{end_dt:%Y%m%dT%H%M}-{h:g}h",
            "top_n": top_n or cfg["selection"]["top_n"]}


def brief_step(store: Store, cfg: dict, run_id: str, end: datetime, clusters: list[dict]) -> str | None:
    """Write the brief for this run. Never raises: a failed brief is stored as such and noted on the run."""
    try:
        from brief import generate_brief  # lazy: keeps the anthropic SDK out of --no-fetch / test imports
        brief = generate_brief(store, run_id, end, clusters, cfg["brief"])
        return None if brief["status"] == "ok" else f"brief failed: {brief.get('error')}"[:500]
    except Exception as e:
        log.exception("brief step crashed")
        return f"brief failed: {type(e).__name__}: {e}"[:500]


def run_pipeline(cfg: dict, store: Store, start: datetime, end: datetime, run_id: str, top_n: int,
                 no_fetch: bool = False, force: bool = False) -> dict:
    """One full run. Returns the run record, with `exit_code` 0 ok/skipped, 1 failed, 2 service unreachable,
    3 another run holds the lock."""
    hours = round((end - start).total_seconds() / 3600, 2)
    lock_file = open(store.root / ".lock", "w")
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log.error("another pipeline run is active")
        return {"run_id": run_id, "status": "locked", "exit_code": 3}

    svc = cfg["services"]
    src = SourceClient(svc["source_url"], svc["request_timeout"])
    smp = SamplerClient(svc["sampler_url"], svc["request_timeout"])
    t0, started = time.monotonic(), datetime.now(timezone.utc).replace(tzinfo=None)
    run = {"run_id": run_id, "status": "failed", "window_start": start, "window_end": end,
           "n_articles": 0, "n_clusters": 0, "n_fetch_ok": 0, "n_fetch_failed": 0, "started_at": started}

    def finish(status: str, note: str | None = None, code: int = 0) -> dict:
        run.update(status=status, note=note, finished_at=datetime.now(timezone.utc).replace(tzinfo=None),
                   seconds=round(time.monotonic() - t0, 1))
        store.record_run(run)
        log.info("run %s: %s%s", run_id, status, f" ({note})" if note else "")
        run["exit_code"] = code
        return run

    try:
        src.health()
        smp.health()
        log.info("run %s  window %s -> %s (%gh)", run_id, iso(start), iso(end), hours)

        # 1. source: articles in the window
        arts = src.articles(iso(start), iso(end))
        run["n_articles"] = len(arts)
        log.info("source: %d articles", len(arts))
        if len(arts) < cfg["window"]["min_headlines"]:
            return finish("skipped", f"only {len(arts)} articles (min {cfg['window']['min_headlines']})")
        by_id = {a["gkg_record_id"]: a for a in arts}

        # 2. sampler: cluster headlines, keep the important clusters
        headlines = [{"id": a["gkg_record_id"], "headline": a["title"], "source": a["source"] or "",
                      "timestamp": a["ts"]} for a in arts]
        sub = smp.submit(run_id, headlines, force=force)
        log.info("sampler: run %s %s%s", run_id, sub["status"], " (reused)" if sub.get("reused") else "")
        smp.wait(run_id, svc["sampler_timeout"], svc["poll_seconds"],
                 on_update=lambda s: log.info("sampler: %s %s", s["status"], s.get("step") or ""))
        result = smp.clusters(run_id, top_n)
        clusters = result["clusters"][:top_n]
        run["n_clusters"] = len(clusters)
        log.info("sampler: %d stories, %d noise; keeping top %d clusters",
                 result["n_stories"], result["n_noise_stories"], len(clusters))

        day = f"{end:%Y-%m-%d}"
        store.write_clusters(run_id, day, [{
            "run_id": run_id, "window_start": start, "window_end": end, "rank": c["rank"],
            "cluster_id": c["cluster_id"], "score": c["score"], "keywords": c["keywords"], "size": c["size"],
            "n_stories": c["n_stories"], "n_sources": c["n_sources"], "coherence": c["coherence"],
            "velocity": c["velocity"], "member_ids": c["member_ids"],
            "zone_groups": sorted({z for i in c["member_ids"] for z in by_id[i]["zone_groups"]}),
            "buckets": sorted({b for i in c["member_ids"] for b in by_id[i]["buckets"]}),
        } for c in clusters])

        # 3. full article text for those clusters
        if no_fetch:
            return finish("ok", "clusters only (--no-fetch)")
        fcfg = cfg["fetch"]
        fetcher = Fetcher(fcfg["user_agent"], fcfg["timeout"], fcfg["domain_delay"], fcfg["min_chars"], fcfg["max_bytes"])
        wanted = {url_hash(by_id[i]["url"]) for c in clusters for i in candidate_ids(c, by_id)}
        cached = store.cached_ok(sorted(wanted), exclude_run=run_id)
        with ThreadPoolExecutor(max_workers=fcfg["workers"]) as pool:
            per_cluster = list(pool.map(lambda c: fetch_cluster(fetcher, c, by_id, cached, fcfg, run_id), clusters))
        rows = [r for rs in per_cluster for r in rs]
        run["n_fetch_ok"] = sum(r["status"] == "ok" for r in rows)
        run["n_fetch_failed"] = len(rows) - run["n_fetch_ok"]
        for c, rs in zip(clusters, per_cluster):
            fails = sorted({r["reason"] for r in rs if r["status"] != "ok"})
            log.info("  #%d %-40.40s fetched %d/%d%s", c["rank"], c["keywords"],
                     sum(r["status"] == "ok" for r in rs), fcfg["per_cluster"], f"  failed: {', '.join(fails)}" if fails else "")
        store.write_articles(run_id, day, rows)
        note = None
        if cfg.get("brief", {}).get("enabled", False):
            note = brief_step(store, cfg, run_id, end, clusters)
        return finish("ok", note)
    except ServiceError as e:
        log.error("%s", e)
        return finish("failed", str(e)[:500], code=2 if "unreachable" in str(e) else 1)
    except Exception as e:
        log.exception("run failed")
        return finish("failed", f"{type(e).__name__}: {e}"[:500], code=1)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", type=Path, default=HERE / "config.toml")
    ap.add_argument("--hours", type=float, help="window length (default from config)")
    ap.add_argument("--start", help="ISO 8601 UTC; with --end overrides --hours")
    ap.add_argument("--end", help="ISO 8601 UTC; default: now, floored to 15 min")
    ap.add_argument("--top-n", type=int, help="clusters to fetch text for (default from config)")
    ap.add_argument("--run-id", help="default: <window end>-<hours>h; same id re-runs idempotently")
    ap.add_argument("--no-fetch", action="store_true", help="stop after clustering")
    ap.add_argument("--force", action="store_true", help="re-run the sampler even if this run_id finished")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    cfg, store = load_config(args.config)
    r = resolve_run(cfg, args.hours, args.start, args.end, args.top_n, args.run_id)
    return run_pipeline(cfg, store, r["start"], r["end"], r["run_id"], r["top_n"],
                        no_fetch=args.no_fetch, force=args.force)["exit_code"]


if __name__ == "__main__":
    sys.exit(main())
