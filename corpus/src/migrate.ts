/**
 * Applies the .sql files of migrations/ in name order, once each, tracked in corpus_migrations. The files are
 * the backend's Drizzle migrations (storage/drizzle/<name>/migration.sql) plus an extension step; this
 * runner replaces drizzle-kit so the project needs nothing but `pg`. Statements inside a file
 * are separated by Drizzle's `--> statement-breakpoint` marker. Each file runs in a transaction.
 *
 * A database that already has the corpus tables from the backend app (applied by drizzle-kit,
 * which tracks them elsewhere) is not touched unless you pass --baseline, which only records the
 * files as applied.
 */
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import type { Log } from './log.ts';

export const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);

export async function listMigrations(dir = MIGRATIONS_DIR): Promise<string[]> {
  return (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
}

/** The statements of one migration file. */
export const splitStatements = (sql: string) =>
  sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.replace(/--.*$/gm, '').trim() !== '');

export async function migrate(
  pool: Pool,
  log: Log,
  opts: { baseline?: boolean; dir?: URL } = {},
): Promise<{ applied: string[]; baselined: string[] }> {
  const dir = opts.dir ?? MIGRATIONS_DIR;
  const files = await listMigrations(dir);
  const client = await pool.connect();
  const applied: string[] = [];
  const baselined: string[] = [];
  try {
    // serialize concurrent `migrate` calls
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [
      'corpus_migrate',
    ]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS corpus_migrations (
         name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Set(
      (
        await client.query<{ name: string }>(
          'SELECT name FROM corpus_migrations',
        )
      ).rows.map((r) => r.name),
    );
    if (!done.size) {
      const existing = await client.query<{ t: string | null }>(
        `SELECT to_regclass('corpus_title') AS t`,
      );
      if (existing.rows[0].t && !opts.baseline)
        throw new Error(
          'corpus_title already exists but this database has no corpus_migrations record ' +
            '(created by the backend app?). Run `migrate --baseline` to record the existing ' +
            'schema as applied without running it, once you have checked it is up to date.',
        );
      if (existing.rows[0].t && opts.baseline) {
        for (const f of files) {
          await client.query(
            'INSERT INTO corpus_migrations (name) VALUES ($1)',
            [f],
          );
          baselined.push(f);
        }
        log(`baselined ${baselined.length} migrations without running them`);
        return { applied, baselined };
      }
    }
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(new URL(f, dir), 'utf8');
      await client.query('BEGIN');
      try {
        for (const stmt of splitStatements(sql)) await client.query(stmt);
        await client.query('INSERT INTO corpus_migrations (name) VALUES ($1)', [
          f,
        ]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
      applied.push(f);
      log(`applied ${f}`);
    }
    if (!applied.length) log('schema is up to date');
    return { applied, baselined };
  } finally {
    await client
      .query('SELECT pg_advisory_unlock(hashtext($1))', ['corpus_migrate'])
      .catch(() => undefined);
    client.release();
  }
}
