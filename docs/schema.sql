-- marketatlas source: proposed Postgres schema (design draft, not migrated).
-- News events themselves stay in Parquet + DuckDB; Postgres holds users, configs and history.

-- ============================================================ Better Auth (core, standard)
CREATE TABLE "user" (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  email_verified  BOOLEAN NOT NULL DEFAULT false,
  image           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE session (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  token       TEXT NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  ip_address  TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per login method (email+password, Google, ...).
CREATE TABLE account (
  id                        TEXT PRIMARY KEY,
  user_id                   TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  account_id                TEXT NOT NULL,
  provider_id               TEXT NOT NULL,      -- 'credential' | 'google' | ...
  password                  TEXT,               -- hash, credential provider only
  access_token              TEXT,
  refresh_token             TEXT,
  id_token                  TEXT,
  access_token_expires_at   TIMESTAMPTZ,
  refresh_token_expires_at  TIMESTAMPTZ,
  scope                     TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Email verification / password reset tokens.
CREATE TABLE verification (
  id          TEXT PRIMARY KEY,
  identifier  TEXT NOT NULL,
  value       TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================ user configs
-- A user's named config ("Britain finance"). Edits create new versions.
CREATE TABLE config (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable snapshot of zones + markets (same shape as zones.yaml / markets.yaml).
CREATE TABLE config_version (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  config_id   UUID NOT NULL REFERENCES config(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  zones       JSONB NOT NULL,
  markets     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (config_id, version)
);

-- ============================================================ monitoring
-- "Watch this config for spikes."
CREATE TABLE monitor (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  config_version_id  UUID NOT NULL REFERENCES config_version(id),
  active             BOOLEAN NOT NULL DEFAULT true,
  z_threshold        DOUBLE PRECISION NOT NULL DEFAULT 3,
  min_stories        INTEGER NOT NULL DEFAULT 5,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every spike a monitor detected (replaces alerts_sent).
CREATE TABLE spike (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id      UUID NOT NULL REFERENCES monitor(id) ON DELETE CASCADE,
  date            DATE NOT NULL,
  zone_group      TEXT NOT NULL,
  market_bucket   TEXT NOT NULL,
  n_stories       INTEGER NOT NULL,
  baseline_mean   DOUBLE PRECISION NOT NULL,
  z               DOUBLE PRECISION NOT NULL,
  notified_at     TIMESTAMPTZ,            -- null = not sent yet
  UNIQUE (monitor_id, date, zone_group, market_bucket)
);

-- ============================================================ reports
CREATE TYPE report_status AS ENUM ('queued', 'running', 'done', 'failed');

-- On-demand report for a date range.
CREATE TABLE report (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  config_version_id  UUID NOT NULL REFERENCES config_version(id),
  range_start        TIMESTAMPTZ NOT NULL,
  range_end          TIMESTAMPTZ NOT NULL,
  status             report_status NOT NULL DEFAULT 'queued',
  sampler_version    TEXT,
  output_path        TEXT,                -- where report.md is stored
  error              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ,
  CHECK (range_end > range_start)
);

-- ============================================================ ingest (system, not per user)
-- Which GDELT 15-min files were fetched.
CREATE TABLE ingest_log (
  file_url      TEXT PRIMARY KEY,
  feed          TEXT NOT NULL,
  file_ts       TIMESTAMPTZ NOT NULL,
  ingested_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  rows_in       INTEGER,
  rows_kept     INTEGER,
  records_kept  INTEGER,
  status        TEXT NOT NULL CHECK (status IN ('ok', 'missing', 'error')),
  error         TEXT,
  attempts      INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX ON session (user_id);
CREATE INDEX ON account (user_id);
CREATE INDEX ON config (user_id);
CREATE INDEX ON monitor (user_id);
CREATE INDEX ON spike (monitor_id, date);
CREATE INDEX ON report (user_id, created_at DESC);
CREATE INDEX ON ingest_log (file_ts);
