#!/usr/bin/env python3
"""Post new spike alerts (once per date x zone_group x bucket) + ingest health check.

Notifiers (pluggable; all enabled ones receive every message):
  - log/stdout       always on
  - Slack            env SLACK_WEBHOOK_URL
  - Telegram         env TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
Add a new one by subclassing Notifier and registering it in build_notifiers().
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import datetime, timedelta, timezone

import requests

import ingest as I

log = logging.getLogger("alerts")

HEALTH_STALE_HOURS = 2
HEALTH_REPEAT_HOURS = 6


class Notifier:
    name = "base"

    def send(self, text: str) -> None:
        raise NotImplementedError


class LogNotifier(Notifier):
    name = "log"

    def send(self, text):
        log.warning("ALERT\n%s", text)


class SlackNotifier(Notifier):
    name = "slack"

    def __init__(self, url):
        self.url = url

    def send(self, text):
        requests.post(self.url, json={"text": text}, timeout=20).raise_for_status()


class TelegramNotifier(Notifier):
    name = "telegram"

    def __init__(self, token, chat_id):
        self.token, self.chat_id = token, chat_id

    def send(self, text):
        requests.post(f"https://api.telegram.org/bot{self.token}/sendMessage",
                      json={"chat_id": self.chat_id, "text": text[:4000],
                            "disable_web_page_preview": True}, timeout=20).raise_for_status()


def build_notifiers() -> list[Notifier]:
    ns: list[Notifier] = [LogNotifier()]
    if os.environ.get("SLACK_WEBHOOK_URL"):
        ns.append(SlackNotifier(os.environ["SLACK_WEBHOOK_URL"]))
    if os.environ.get("TELEGRAM_BOT_TOKEN") and os.environ.get("TELEGRAM_CHAT_ID"):
        ns.append(TelegramNotifier(os.environ["TELEGRAM_BOT_TOKEN"], os.environ["TELEGRAM_CHAT_ID"]))
    return ns


def notify(notifiers, text) -> bool:
    ok = False
    for n in notifiers:
        try:
            n.send(text)
            ok = True
        except Exception as e:
            log.error("notifier %s failed: %s", n.name, e)
    return ok


def spike_message(con, a) -> str:
    date, group, bucket, n, mean, z = a
    heads = con.execute("""
        SELECT any_value(title), any_value(url), count(*) AS c
        FROM events
        WHERE date = ? AND zone_group = ? AND market_bucket = ? AND title <> ''
        GROUP BY dedup_key ORDER BY c DESC LIMIT 5
    """, [date, group, bucket]).fetchall()
    lines = [f"[SPIKE] {group} / {bucket} on {date}: {n} stories (28d mean {mean:.1f}, z={z:.1f})"]
    lines += [f"- {t} ({c}x) {u}" for t, u, c in heads]
    return "\n".join(lines)


def check_spikes(con, notifiers, days_back: int) -> int:
    rows = con.execute("""
        SELECT s.date, s.zone_group, s.market_bucket, s.n, s.baseline_mean, s.z
        FROM spike_alerts s
        LEFT JOIN alerts_sent a USING (date, zone_group, market_bucket)
        WHERE a.date IS NULL AND s.date >= current_date - ?::INTEGER
        ORDER BY s.date, s.z DESC
    """, [days_back]).fetchall()
    sent = 0
    for a in rows:
        if notify(notifiers, spike_message(con, a)):
            con.execute("INSERT INTO alerts_sent VALUES (?, ?, ?, ?, ?, now())",
                        [a[0], a[1], a[2], a[3], a[5]])
            sent += 1
    return sent


def check_health(con, notifiers) -> None:
    last = con.execute("SELECT max(file_ts) FROM ingest_log WHERE status = 'ok'").fetchone()[0]
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if last is not None and now - last < timedelta(hours=HEALTH_STALE_HOURS):
        return
    prev = con.execute("""SELECT max(sent_at) FROM alerts_sent
                          WHERE zone_group = '_health'""").fetchone()[0]
    if prev is not None and now - prev < timedelta(hours=HEALTH_REPEAT_HOURS):
        return
    msg = f"[HEALTH] no GDELT file ingested since {last} UTC (> {HEALTH_STALE_HOURS} h). Check fetch.py / cron."
    if notify(notifiers, msg):
        con.execute("""INSERT INTO alerts_sent VALUES (current_date, '_health', ?, 0, 0, now())
                       ON CONFLICT DO UPDATE SET sent_at = now()""", [now.strftime("stale-%H")])


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days-back", type=int, default=1, help="only alert on spikes this recent")
    ap.add_argument("--no-health", action="store_true")
    args = ap.parse_args(argv)
    I.setup_logging()
    notifiers = build_notifiers()
    con = I.connect()
    try:
        I.init_db(con)
        if I.apply_views(con):
            n = check_spikes(con, notifiers, args.days_back)
            log.info("%d new spike alert(s)", n)
        if not args.no_health:
            check_health(con, notifiers)
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
