import "server-only";
import { Pool } from "pg";

// One pool per server process. Every connection opens read-only, so nothing in this app can
// write to the database even by mistake.
const g = globalThis as unknown as { __adminPool?: Pool };

export const pool =
  g.__adminPool ??
  (g.__adminPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    options: "-c default_transaction_read_only=on -c statement_timeout=20000",
  }));

export type Row = Record<string, unknown>;
export const q = (sql: string, params: unknown[] = []) => pool.query<Row>(sql, params).then((r) => r.rows);
