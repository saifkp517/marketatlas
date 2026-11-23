# DB Requirements

Business rules for the marketatlas database. Build one section at a time.

Stack: Nest.js 11, Drizzle, Postgres (app data), Better Auth (auth + organizations).
News articles live in Postgres too (`article`), one set per project.

## 1. Auth (Better Auth, standard setup)
- Users sign up with email + password; Google sign-in optional.
- Email must be verified.
- Tables are owned by Better Auth: `user`, `session`, `account`, `verification`.
  - `account`: one row per login method of a user (password, Google, ...).
  - `verification`: short-lived tokens for email verification and password reset.
- We never write to these tables directly.

## 2. Organizations and teams (Better Auth organization plugin)
- Every user gets a personal organization on sign-up.
- Users can create more organizations and invite others by email.
- Roles: owner, admin, member. Finer permissions via Better Auth access control.
- Tables: `organization`, `member`, `invitation` (+ `team` if sub-teams are needed).

## 3. Projects
- A project belongs to an organization, not a user.
- A project holds: its config, its alert rules, its reports.
- Anyone in the organization can see its projects; editing depends on role.

## 4. Project config
- Config = zones + markets/themes (same shape as `backend/config/zones.yaml` and `markets.yaml`).
- Every edit saves a new version (`project_config`); old versions are never changed.
- A config is validated with the classifier's `buildRules` before saving; invalid configs are rejected.
- Endpoints: `GET` / `PUT` the project's current config.

## 5. Sharing
- Teammates get full project access by joining the organization (`member`). No per-project
  membership table.
- Share links are for a single report, not a whole project: `share_link` points to `report`
  (one report -> many links).
- A link holder sees only that one report: no project, config, alerts, or other reports.
- Links are view-only (no role).
- A link has: random token, optional expiry, optional max uses, created by (user).
- Links can be revoked.
- Open question: must link holders log in, or can they view without an account?

## 6. Reports
- A user requests a report for a project and a date range (`start` → `end`).
- The report records which config version it used.
- Flow: `queued` → `running` → `done` / `failed`.
- A background job pulls the project's articles for the range from `article`, runs the Python sampler as a
  command, stores `report.md`, saves the path.
- Reports can only cover dates we have data for.
- Every report is kept as history for the project.

## 7. Alerts
- Notification channels (Discord, Telegram, Slack, email) belong to the organization and
  can be reused across its projects. Secrets (webhook URLs, tokens) are stored encrypted.
- Alert rules belong to a project. A rule watches one of:
  - specific zones,
  - specific themes,
  - the project's own chosen themes.
- A rule has a spike threshold (z-score, default 3) and a minimum story count (default 5).
- A rule sends to one or more channels.
- Rules can be turned on/off.

## 8. Spikes
- A spike = a day where the story count for a zone / theme / market is far above its
  previous 28-day baseline (z >= threshold, n >= min stories, at least 14 baseline days).
- Every detected spike is stored, linked to the rule that caught it.
- Users can view a project's full spike history.
- Theme-level spikes need daily per-theme counts from `article` (new query, not built yet).

## 9. Alert delivery
- Each spike sent to each channel is logged (sent / failed, time).
- The same spike is never sent twice to the same channel.

## 10. Ingest (per project)
- Every project ingests GDELT with its own config. There is no global default config;
  a project without a config is skipped.
- `ingest_log` records "did project X process GDELT file Y": ok / missing / error, attempts.
  Deleted with the project.
- `article` holds the articles a project's config kept, raw GDELT fields only (title, url,
  source, time, countries, places, themes, orgs). The classifier only decides keep/drop.
  Deleted with the project.
- When a project gets a config, it backfills its last `backfill_days` (user-set, 1-30,
  default 7) newest file first, then keeps up every 15 minutes. One download at a time;
  projects take turns.
- Users can pause / resume fetching per project (`fetch_paused`); articles stay.
- Editing a config keeps old articles; only files processed after the edit use the new rules.
- Each file's articles are saved as soon as it is done; the UI reads progress from the
  `ingest` endpoint. No push messages: a backfill must not ping the whole team.
- Known limit: the same GDELT file is downloaded once per project.

## Build order
1. Postgres + Drizzle setup, `ingest_log`
2. Better Auth (core)
3. Organizations
4. Projects + project config
5. Reports
6. Alert channels + rules
7. Spikes + delivery
8. Sharing links
