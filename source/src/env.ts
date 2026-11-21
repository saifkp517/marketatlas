import { existsSync } from 'node:fs';

// Load .env before anything reads process.env (db client, auth config).
// Must be the first import in main.ts.
if (existsSync('.env')) process.loadEnvFile('.env');
