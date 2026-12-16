// Runs both sets of migrations without drizzle-kit, so the server needs no build tools.
// Run from backend/ (it reads .env and the migration folders there): node dist/db/migrate.js
import '../env';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const db = drizzle({ client: pool });
  try {
    // Main first: the headline tables need the pgvector extension it creates.
    await migrate(db, { migrationsFolder: 'drizzle' });
    await migrate(db, {
      migrationsFolder: 'src/storage/drizzle',
      migrationsTable: '__drizzle_migrations_storage',
    });
    console.log('migrations up to date');
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
