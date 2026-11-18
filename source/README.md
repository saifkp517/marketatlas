# GDELT chokepoint monitor

Monitors English-language GDELT GKG 2.1 news for the Strait of Hormuz, the Persian Gulf, the Red Sea / Bab el-Mandeb corridor and the Arabian Sea. Every stored row is tagged with a **zone** and a **market bucket** (risk, crude_refined, lng_gas, fertilizer_agri, shipping_insurance, other). Spikes are detected per (zone_group, bucket).

Running cost is **$0**. It uses free GDELT file downloads, Python, and Parquet + DuckDB on one small VM.

- What we filter on (people-readable): [FILTERING_CRITERIA.md](FILTERING_CRITERIA.md)
- Rules (machine-readable, source of truth): [config/zones.yaml](config/zones.yaml), [config/markets.yaml](config/markets.yaml)
- Reports: [reports/](reports/)

## Layout

| File | Role |
|---|---|
| `classify.py` | Pure parsing + classification (zones × buckets). Unit-tested in `tests/`. |
| `ingest.py` | Shared I/O: download, unzip in memory, write Parquet, `ingest_log`, locks |
| `fetch.py` | Live ingest (cron every 15 min) + 24 h gap fill |
| `backfill.py` | Date-range backfill, resumable (`--start --end --feeds` or `--days`) |
| `compact.py` | Hourly: merge each finished day's 15-min parts into one file |
| `alerts.py` | Hourly: post new spike alerts + 2 h ingest health check |
| `views.sql` | DuckDB views: `events`, `daily_counts`, `coverage_days`, `group_daily`, `spike_scores`, `spike_alerts` |
| `tools/discover.py` | One-off: FeatureIDs GDELT assigns to zone names + theme frequencies |
| `deploy/` | `crontab`, `run.sh`, systemd units |

Data:

```
data/events/date=YYYY-MM-DD/part-<file_ts>-<en|tr>.parquet   # 15-min parts
data/events/date=YYYY-MM-DD/compacted-YYYY-MM-DD.parquet      # after compact.py
data/gdelt.duckdb                                              # ingest_log, alerts_sent, views
```

## Setup on a fresh Ubuntu VM (Oracle Always Free / GCP e2-micro)

```bash
sudo apt-get update && sudo apt-get install -y python3-venv git
sudo timedatectl set-timezone UTC
sudo useradd -m -s /bin/bash gdelt
sudo mkdir -p /opt/gdelt-monitor && sudo chown gdelt: /opt/gdelt-monitor
# copy this folder to /opt/gdelt-monitor (git clone / scp / rsync), then as user gdelt:
cd /opt/gdelt-monitor
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q tests
mkdir -p logs && chmod +x deploy/run.sh
```

Optional notifiers. Put them in `/opt/gdelt-monitor/.env`; `deploy/run.sh` loads that file:

```bash
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
TELEGRAM_BOT_TOKEN=123:abc
TELEGRAM_CHAT_ID=-100123
```

Alerts always go to the log too. To add another channel, subclass `Notifier` in `alerts.py`.

### Schedule: cron

```bash
crontab deploy/crontab
```

### Schedule: systemd (instead of cron)

```bash
sudo cp deploy/systemd/*.service deploy/systemd/*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gdelt-fetch.timer gdelt-hourly.timer
systemctl list-timers 'gdelt-*'
```

## Backfill

```bash
# count only
.venv/bin/python backfill.py --start 2026-03-01 --end 2026-11-15 --dry-run
# baseline: last 60 days, English feed (~5.8k files)
.venv/bin/python backfill.py --days 60 --workers 4
# validation windows, English only
.venv/bin/python backfill.py --start 2026-04-10 --end 2026-04-25 --feeds en
.venv/bin/python backfill.py --start 2026-05-01 --end 2026-05-08 --feeds en
.venv/bin/python backfill.py --start 2026-07-10 --end 2026-07-19 --feeds en
.venv/bin/python compact.py
```

Notes:

- Backfill is resumable. Files already `ok` in `ingest_log` are skipped. 404s are skipped on later runs unless you pass `--retry-missing`.
- Measured speed: one day of both feeds (192 files, before the English-only change; now 96) took ~3 min with 4 workers on a 4-core machine. An e2-micro will be slower, so run long backfills on a laptop and copy `data/` over.
- Raw zips are never written to disk.

## Querying

```bash
.venv/bin/python -c "import duckdb; con=duckdb.connect('data/gdelt.duckdb', read_only=True); print(con.sql('select * from daily_counts order by date desc limit 20'))"
```

The views use relative paths, so run queries from the project root. Useful starting points:

```sql
-- what is happening in Hormuz for LNG today
SELECT ts, source, title, url FROM events
WHERE zone_group = 'hormuz' AND market_bucket = 'lng_gas' AND date = current_date;

-- why did a record land in a zone?
SELECT zone, zone_evidence, title FROM events WHERE zone = 'red_sea' LIMIT 20;

-- spike scores (incl. days without a full 28-day baseline)
SELECT * FROM spike_scores WHERE z >= 3 ORDER BY date DESC;
```

## How alerting works

- Unit: count of distinct `dedup_key` (normalized title) per day per (zone_group, market_bucket).
- Spike: z ≥ 3 vs. the previous 28 days **and** n ≥ 5 **and** ≥ 14 baseline days. Bucket `other` and tone are never used.
- Gaps: only days with ≥ 48 English files ingested count as baseline days (`coverage_days`). Gaps between backfill windows are not read as zero-news days.
- Each (date, zone_group, bucket) is posted once (`alerts_sent` table).
- Health: if the newest ingested file is older than 2 h, a `[HEALTH]` alert is posted, repeated at most every 6 h.

## Operational notes

- **Locks:** fetch, backfill and compact each hold their own lock file in `data/`. DuckDB is opened only briefly, so backfill and live fetch can run at the same time.
- **Idempotent:** a source file always writes the same part file name, so re-ingesting overwrites it. Compaction dedups on (gkg_record_id, zone, market_bucket).
- **English only:** the translation feed is disabled (`FEEDS` in `ingest.py`). Translated records and non-Latin titles are also rejected in `classify.py`.
- **md5:** only the files named in `lastupdate*.txt` have an md5, and it is verified. Gap-filled files rely on the zip CRC.
- **Later:** the Parquet files can be loaded into BigQuery's free tier if sharing is needed. Not built.
