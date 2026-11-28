/**
 * Throwaway Postgres database for SQL tests. Needs TEST_DATABASE_URL (any database on a server
 * with pgvector); each call creates its own database, applies every drizzle migration, and
 * `close()` drops it. See the header of stories/stories.spec.ts.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, Pool } from 'pg';

export const adminUrl = process.env.TEST_DATABASE_URL;
/** `describe` that runs only when a test database is configured. */
export const sqlDescribe = adminUrl ? describe : describe.skip;

export async function createTestDb(prefix: string) {
  const name = `${prefix}_${process.pid}_${Date.now()}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const u = new URL(adminUrl as string);
  u.pathname = `/${name}`;
  const pool = new Pool({ connectionString: u.toString() });
  const dir = join(__dirname, '../../drizzle');
  for (const d of readdirSync(dir).sort()) {
    const sql = readFileSync(join(dir, d, 'migration.sql'), 'utf8');
    for (const stmt of sql.split('--> statement-breakpoint'))
      if (stmt.trim()) await pool.query(stmt);
  }
  await pool.query(
    `INSERT INTO organization (id, name, slug, created_at) VALUES ('org1', 'Org', 'org', now())`,
  );

  async function project(): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO project (id, organization_id, name) VALUES ($1, 'org1', 'p')`,
      [id],
    );
    return id;
  }

  async function close() {
    await pool.end();
    const a = new Client({ connectionString: adminUrl });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${name}`);
    await a.end();
  }
  return { pool, project, close };
}
