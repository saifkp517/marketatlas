import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as authSchema from './auth-schema';
import { relations } from './relations';
import * as appSchema from './schema';
import * as semanticSchema from './schema-semantic';
import * as watchSchema from './schema-watch';

export const schema = { ...authSchema, ...appSchema, ...semanticSchema, ...watchSchema };

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle({ client: pool, relations });
export type Db = typeof db;
