# Build Order

Build one slice at a time: backend + frontend together, test it end to end, then move on.
One slice per Claude session keeps context small.

## Status
- [x] Database schema (`backend/src/db/schema.ts`, `drizzle/0000_init.sql`)
- [ ] Local DB set up and migrated (see below)

## Slices
1. **Auth + organizations**: sign up, verify email, log in/out, reset password, org switcher,
   members, invites.
2. **Projects + config**: project list, create, archive; edit config, validation, version history.
3. **Reports + sharing**: new report, status, viewer, history; share links (expiry, max uses, revoke).
4. **Channels + rules**: org channels (Discord/Telegram/Slack/email), project rules, on/off.
5. **Spikes + alert sending**: build and test the detection logic alone first (no UI), then
   delivery, then the spike history screen.

## Decide before the slice that needs it
- Slice 3: must share-link viewers log in? Where are `report.md` files stored? How does the
  job run the Python sampler?
- Slice 4: where is the encryption key for channel secrets kept?
- Slice 5: how often detection runs; DuckDB per-theme daily counts (not built yet);
  message format per channel; retries on failed sends.

## Before slice 1: local DB
```bash
sudo -u postgres createuser -s saif
createdb marketatlas
cp backend/.env.example backend/.env   # then fill in values
cd backend && npm run db:migrate
```

## Starting a session
"Read docs/ORDER.md, FEATURES.md and DB_REQUIREMENTS.md. Build slice N."

Reference: `docs/FEATURES.md` (screens), `docs/DB_REQUIREMENTS.md` (business rules).
