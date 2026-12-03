import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as drizzleNeon, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { getDbEnv } from './env.js';
import { type DbSchema, schema } from './schema/index.js';

export type DbDriver = 'pg' | 'neon';

/**
 * Shared Drizzle database type compatible with both local node-postgres and
 * Neon serverless Pool drivers (both support interactive SQL transactions).
 */
export type Database = NodePgDatabase<DbSchema> | NeonDatabase<DbSchema>;

export interface CreateDbOptions {
  connectionUrl: string;
  driver?: DbDriver;
}

export interface DbClientHandle {
  db: NodePgDatabase<DbSchema>;
  driver: DbDriver;
  close: () => Promise<void>;
}

/**
 * Detects whether a PostgreSQL connection URL targets Neon serverless hosting
 * (*.neon.tech) or a standard/local PostgreSQL instance (pgAdmin / local pg).
 */
export function detectDbDriver(connectionUrl: string, override?: DbDriver): DbDriver {
  if (override) {
    return override;
  }

  try {
    const { hostname } = new URL(connectionUrl);
    if (hostname.toLowerCase().endsWith('.neon.tech')) {
      return 'neon';
    }
  } catch {
    // Fall back to standard node-postgres driver when URL parsing fails
  }

  return 'pg';
}

/**
 * Creates a Drizzle ORM PostgreSQL client backed by either local node-postgres
 * (pg.Pool) or Neon serverless (@neondatabase/serverless Pool).
 */
export function createDb({ connectionUrl, driver }: CreateDbOptions): DbClientHandle {
  const resolvedDriver = detectDbDriver(connectionUrl, driver);

  if (resolvedDriver === 'neon') {
    const pool = new NeonPool({ connectionString: connectionUrl });
    const db = drizzleNeon({ client: pool, schema }) as unknown as NodePgDatabase<DbSchema>;
    return {
      db,
      driver: 'neon',
      close: async () => {
        await pool.end();
      },
    };
  }

  const pool = new pg.Pool({ connectionString: connectionUrl });
  const db = drizzlePg({ client: pool, schema });
  return {
    db,
    driver: 'pg',
    close: async () => {
      await pool.end();
    },
  };
}

let cachedHandle: DbClientHandle | null = null;

/**
 * Lazily creates and caches the process-default Drizzle DB client from process.env.
 */
export function getDb(): NodePgDatabase<DbSchema> {
  if (!cachedHandle) {
    const { DATABASE_URL } = getDbEnv();
    cachedHandle = createDb({ connectionUrl: DATABASE_URL });
  }

  return cachedHandle.db;
}

export async function closeDb(): Promise<void> {
  if (cachedHandle) {
    await cachedHandle.close();
    cachedHandle = null;
  }
}
