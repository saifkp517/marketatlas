// Storage's own migrations, separate from the backend's (../../drizzle.config.ts).
// Run from backend/: npx drizzle-kit generate|migrate --config src/storage/drizzle.config.ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/storage/schema.ts',
  out: './src/storage/drizzle',
  migrations: { table: '__drizzle_migrations_storage' },
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
});
