import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseConnection {
  pool: pg.Pool;
  db: AppDatabase;
  close: () => Promise<void>;
}

/**
 * Creates a pooled PostgreSQL + Drizzle connection.
 * Reuse one instance per process so we stay well within Postgres/Neon connection limits.
 */
export function createDatabase(connectionString: string, maxConnections = 10): DatabaseConnection {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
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
