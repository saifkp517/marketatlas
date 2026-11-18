#!/usr/bin/env python3
"""Backfill a date range. Resumable: files already 'ok' in ingest_log are skipped.

Examples
  # baseline: last 60 days, English feed
  python backfill.py --days 60
  # a validation window, English only
  python backfill.py --start 2026-04-10 --end 2026-04-25 --feeds en
  # just count the files, download nothing
  python backfill.py --start 2026-03-01 --end 2026-11-15 --dry-run
"""
from __future__ import annotations

import argparse
import logging
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone

import ingest as I

log = logging.getLogger("backfill")


def _day(s: str) -> datetime:
    return datetime.strptime(s, "%Y-%m-%d").replace(tzinfo=timezone.utc)


def _worker(url: str) -> dict:
    return I.process_file(url)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--start", help="YYYY-MM-DD (inclusive, UTC)")
    ap.add_argument("--end", help="YYYY-MM-DD (inclusive, UTC); default: now")
    ap.add_argument("--days", type=int, help="alternative to --start: the last N days up to now")
    ap.add_argument("--feeds", default=",".join(I.FEEDS), help="comma list; English only (en)")
    ap.add_argument("--workers", type=int, default=4, help="parallel downloads (4-8 is polite)")
    ap.add_argument("--retry-missing", action="store_true", help="also retry files logged as 404/error")
    ap.add_argument("--dry-run", action="store_true", help="only print how many files would be fetched")
    ap.add_argument("--batch", type=int, default=50, help="flush ingest_log every N files")
    args = ap.parse_args(argv)
    I.setup_logging()

    now = I.floor15(datetime.now(timezone.utc) - timedelta(minutes=20))
    if args.days:
        start = I.floor15(now - timedelta(days=args.days))
    elif args.start:
        start = _day(args.start)
    else:
        ap.error("give --start or --days")
    end = min(now, _day(args.end) + timedelta(days=1) - timedelta(minutes=15)) if args.end else now
    feeds = [f.strip() for f in args.feeds.split(",") if f.strip()]
    if any(f not in I.FEEDS for f in feeds):
        ap.error(f"only these feeds are enabled: {','.join(I.FEEDS)} (English only)")

    urls = I.expected_urls(start, end, feeds)
    per_feed = {f: sum(1 for u in urls if I.parse_file_url(u)[1] == f) for f in feeds}
    log.info("range %s -> %s: %d files %s", start, end, len(urls), per_feed)
    if args.dry_run:
        return 0

    with I.FileLock("backfill") as lock:
        if not lock.acquired:
            log.error("another backfill is running")
            return 1
        state = I.log_state(urls)
        skip = {"ok"} if args.retry_missing else {"ok", "missing"}
        todo = [u for u in urls if state.get(u, ("new", 0))[0] not in skip]
        log.info("%d already done, %d to fetch", len(urls) - len(todo), len(todo))

        t0, done, kept, pending = time.time(), 0, 0, []
        status_counts: dict[str, int] = {}
        with ProcessPoolExecutor(max_workers=args.workers) as ex:
            futs = {ex.submit(_worker, u): u for u in todo}
            for f in as_completed(futs):
                r = f.result()
                pending.append(r)
                done += 1
                kept += r["rows_kept"]
                status_counts[r["status"]] = status_counts.get(r["status"], 0) + 1
                if r["status"] == "error":
                    log.warning("error %s: %s", r["file_url"], r["error"])
                if len(pending) >= args.batch or done == len(todo):
                    I.log_results(pending)
                    pending = []
                    rate = done / max(1e-9, time.time() - t0)
                    eta = (len(todo) - done) / max(rate, 1e-9)
                    log.info("%d/%d files (%.2f/s, eta %.0f min) rows kept=%d %s",
                             done, len(todo), rate, eta / 60, kept, status_counts)
        I.log_results(pending)

    con = I.connect()
    try:
        I.init_db(con)
        I.apply_views(con)
    finally:
        con.close()
    log.info("done: %s", status_counts)
    return 0


if __name__ == "__main__":
    sys.exit(main())
