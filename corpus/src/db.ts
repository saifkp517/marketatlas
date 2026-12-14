import pg from 'pg';
import { requireDatabaseUrl, type Config } from './config.ts';
import { warn } from './log.ts';

/**
 * A small pool: a run needs the advisory-lock connection, one for ingest writes and up to
 * IN_FLIGHT for embeddings. Each Postgres connection also costs the server memory.
 */
export function createPool(cfg: Config): pg.Pool {
  const pool = new pg.Pool({
    connectionString: requireDatabaseUrl(cfg),
    max: 4,
    connectionTimeoutMillis: 15_000,
  });
  // an idle client dropped by the server would otherwise crash the process
  pool.on('error', (e) => warn(`postgres idle client: ${e.message}`));
  return pool;
}
