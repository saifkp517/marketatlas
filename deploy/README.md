# Deploy

Push to `main` -> GitHub Actions checks the backend, SSHes to the VPS, pulls, builds the
waitlist page (`waitlist/dist`, served by nginx) and the backend (pm2), runs migrations.

## One-time on the VPS (as the deploy user)

1. Database:
   ```bash
   sudo -u postgres psql -c "create user marketatlas with password 'CHANGE_ME'" -c "create database marketatlas owner marketatlas"
   ```
2. `~/marketatlas/backend/.env` (create the folder first: `mkdir -p ~/marketatlas/backend`):
   ```
   DATABASE_URL=postgres://marketatlas:CHANGE_ME@localhost:5432/marketatlas
   BETTER_AUTH_SECRET=<openssl rand -base64 32>
   BETTER_AUTH_URL=https://marketatlas.duckdns.org
   FRONTEND_URL=https://marketatlas.duckdns.org
   PORT=4010
   MAIL_PROVIDER=gmail
   GMAIL_USER=...
   GMAIL_APP_PASSWORD=...
   EMAIL_FROM=MarketAtlas
   WAITLIST_REPLY_TO=...
   ```
3. pm2 (if missing): `npm i -g pm2 && pm2 startup` (run the command it prints).
4. nginx site, then HTTPS:
   ```bash
   sed "s#__DOMAIN__#marketatlas.duckdns.org#; s#__ROOT__#$HOME/marketatlas#" deploy/nginx.conf | sudo tee /etc/nginx/sites-available/marketatlas
   sudo ln -s /etc/nginx/sites-available/marketatlas /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d marketatlas.duckdns.org
   ```
   (The first deploy creates `deploy/nginx.conf` on the VPS; run step 4 after it.)
   nginx's user must be able to read `~/marketatlas/waitlist/dist` (`chmod o+x ~` if it can't).

## GitHub repo secrets

`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` (a private key whose public half is in the VPS user's
`authorized_keys`), optional `VPS_PORT`.

PORT 4010 is arbitrary: change it in `.env` and `nginx.conf` together if it collides.
