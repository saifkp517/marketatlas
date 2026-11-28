import { existsSync } from 'node:fs';

// Load .env before anything reads process.env (db client, auth config).
// Must be the first import in main.ts.
if (existsSync('.env')) process.loadEnvFile('.env');

// Optional settings that are checked when present. A bad value is dropped with a warning,
// never a crash: alerts just go to the project's own webhook (or nowhere).
const hook = process.env.DISCORD_WEBHOOK_URL;
if (
  hook &&
  !/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/.test(
    hook,
  )
) {
  console.warn(
    'DISCORD_WEBHOOK_URL is set but is not a Discord webhook URL; ignoring it.',
  );
  delete process.env.DISCORD_WEBHOOK_URL;
}
