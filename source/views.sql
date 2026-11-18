-- DuckDB views over the Hive-partitioned Parquet store.
-- Paths are relative to the project root (scripts chdir there before running this).
-- Applied automatically by fetch.py / backfill.py / alerts.py.

-- One row per record x zone x market_bucket. English only: rows ingested before the
-- English-only rule (translated = true) are hidden here.
CREATE OR REPLACE VIEW events AS
SELECT *
FROM read_parquet('data/events/**/*.parquet', hive_partitioning = true, union_by_name = true)
WHERE NOT coalesce(translated, false);

-- Distinct stories (dedup_key collapses wire reprints) per day/zone/bucket.
CREATE OR REPLACE VIEW daily_counts AS
SELECT date, zone_group, zone, market_bucket,
       count(DISTINCT dedup_key)     AS n_stories,
       count(DISTINCT gkg_record_id) AS n_records
FROM events
GROUP BY ALL;

-- Days that were actually ingested (enough English files), so gaps between
-- backfill windows are not read as zero-news days. Today is always included.
CREATE OR REPLACE VIEW coverage_days AS
SELECT CAST(file_ts AS DATE) AS date,
       count(*) FILTER (WHERE feed = 'en') AS en_files,
       count(*) FILTER (WHERE feed = 'tr') AS tr_files
FROM ingest_log
WHERE status = 'ok'
GROUP BY 1;

-- Daily distinct stories per (zone_group, market_bucket), zero-filled over covered days.
CREATE OR REPLACE VIEW group_daily AS
WITH days AS (
    SELECT date FROM coverage_days WHERE en_files >= 48
    UNION
    SELECT current_date
),
keys AS (
    SELECT DISTINCT zone_group, market_bucket FROM events WHERE market_bucket <> 'other'
),
counts AS (
    SELECT date, zone_group, market_bucket, count(DISTINCT dedup_key) AS n
    FROM events
    WHERE market_bucket <> 'other'
    GROUP BY ALL
)
SELECT d.date, k.zone_group, k.market_bucket, coalesce(c.n, 0) AS n
FROM days d
CROSS JOIN keys k
LEFT JOIN counts c USING (date, zone_group, market_bucket);

-- z-score of each day vs. the previous 28 calendar days (covered days only).
-- stddev is floored at 1 so near-constant baselines don't give infinite z.
CREATE OR REPLACE VIEW spike_scores AS
SELECT *,
       (n - baseline_mean) / greatest(coalesce(baseline_sd, 0), 1.0) AS z
FROM (
    SELECT date, zone_group, market_bucket, n,
           avg(n)         OVER w AS baseline_mean,
           stddev_samp(n) OVER w AS baseline_sd,
           count(*)       OVER w AS baseline_days
    FROM group_daily
    WINDOW w AS (PARTITION BY zone_group, market_bucket ORDER BY date
                 RANGE BETWEEN INTERVAL 28 DAY PRECEDING AND INTERVAL 1 DAY PRECEDING)
);

-- Alert rule: z >= 3 and at least 5 distinct stories, with a real baseline.
-- Tone is deliberately NOT used (conflict coverage is always negative).
CREATE OR REPLACE VIEW spike_alerts AS
SELECT *
FROM spike_scores
WHERE z >= 3 AND n >= 5 AND baseline_days >= 14;
