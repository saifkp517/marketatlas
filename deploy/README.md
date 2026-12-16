# Deploy

Push to `main` (touching `backend/` or `deploy/`) -> GitHub Actions installs the packages, builds the
backend and copies both to the VPS as one file. The VPS unpacks it, runs the migrations and restarts
(pm2); it never installs or builds. If the new version does not start, the previous one is put back. The waitlist page is hosted on
Vercel; the VPS only serves the API at https://marketatlas.duckdns.org.

Vercel env var for the waitlist project: `VITE_WAITLIST_URL=https://marketatlas.duckdns.org/api/waitlist`.

## One-time on the VPS (as the deploy user)

1. Database:
   ```bash
   sudo -u postgres psql -c "create user marketatlas with password 'CHANGE_ME'" -c "create database marketatlas owner marketatlas"
   ```
2. `~/marketatlas/backend/.env` (create the folder first: `mkdir -p ~/marketatlas/backend`):
   ```
   DATABASE_URL=postgres://marketatlas:CHANGE_ME@localhost:5432/marketatlas
   BETTER_AUTH_SECRET=<openssl rand -base64 32>
   BETTER_AUTH_URL=https://marketatlas-d6yg.vercel.app
   FRONTEND_URL=https://marketatlas-d6yg.vercel.app
   PORT=4010
   MAIL_PROVIDER=gmail
   GMAIL_USER=...
   GMAIL_APP_PASSWORD=...
   EMAIL_FROM=MarketAtlas
   WAITLIST_REPLY_TO=...
   ANTHROPIC_API_KEY=...
   OPENAI_API_KEY=...
   ```
   pm2 runs the backend with `NODE_ENV=production` (`deploy/ecosystem.config.cjs`): the chat uses
   the Anthropic API, so the VPS needs no claude CLI, and the backend will not start without that
   key. Search needs the OpenAI key. Development uses `claude -p` and no Anthropic key.
3. pm2 (if missing): `npm i -g pm2 && pm2 startup` (run the command it prints).
4. nginx site, then HTTPS:
   ```bash
   sed "s#__DOMAIN__#marketatlas.duckdns.org#" deploy/nginx.conf | sudo tee /etc/nginx/sites-available/marketatlas
   sudo ln -s /etc/nginx/sites-available/marketatlas /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d marketatlas.duckdns.org
   ```
   (The first deploy creates `deploy/nginx.conf` on the VPS; run step 4 after it.)

## App on Vercel: the API goes through the app's domain

The browser never calls duckdns directly: Vercel rewrites `/api/*` to this server
(`frontend/next.config.ts`), so auth cookies are first-party. (Cookies set for duckdns from the
vercel.app page are third-party; browsers that block them broke Google sign-in with
`state_mismatch`.) That is why `BETTER_AUTH_URL` above is the app's URL.

Vercel env vars for the app:
```
API_ORIGIN=https://marketatlas.duckdns.org
NEXT_PUBLIC_API_URL=https://marketatlas-d6yg.vercel.app
NEXT_PUBLIC_APP_URL=https://marketatlas-d6yg.vercel.app
```
Google OAuth client, authorized redirect URI:
`https://marketatlas-d6yg.vercel.app/api/auth/callback/google`.

Vercel cuts a proxied request at 120 s; the live event stream reconnects on its own.

## GitHub repo secrets

`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` (a private key whose public half is in the VPS user's
`authorized_keys`), optional `VPS_PORT`.

PORT 4010 is arbitrary: change it in `.env` and `nginx.conf` together if it collides.
