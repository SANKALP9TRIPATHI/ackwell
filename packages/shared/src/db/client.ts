import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabasePoolOptions {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
}

export interface DatabaseConnection {
  pool: pg.Pool;
  db: AppDatabase;
  close: () => Promise<void>;
}

/**
 * Creates a pooled PostgreSQL + Drizzle connection.
 * Tunable via options / env vars so free-tier Postgres (e.g. Neon) never hits max_connections.
 */
export function createDatabase(
  connectionString: string,
  options: number | DatabasePoolOptions = {},
): DatabaseConnection {
  const resolved: DatabasePoolOptions = typeof options === 'number' ? { max: options } : options;

  const pool = new Pool({
    connectionString,
    max: resolved.max ?? 10,
    idleTimeoutMillis: resolved.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: resolved.connectionTimeoutMillis ?? 5_000,
    allowExitOnIdle: false,
  });

  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    },
  };
}
