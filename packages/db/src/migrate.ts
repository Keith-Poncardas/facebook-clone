import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate as migrateNeon } from 'drizzle-orm/neon-serverless/migrator';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { createDb, type DbDriver } from './client.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_MIGRATIONS_FOLDER = path.resolve(currentDir, '../drizzle');

export interface MigrateDbOptions {
  connectionUrl: string;
  driver?: DbDriver;
  migrationsFolder?: string;
}

/**
 * Applies checked-in Drizzle SQL migrations (including pg_trgm extension setup)
 * against the target PostgreSQL database (prefers DATABASE_DIRECT_URL on Neon).
 */
export async function migrateDb({
  connectionUrl,
  driver,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
}: MigrateDbOptions): Promise<void> {
  const handle = createDb({ connectionUrl, driver });

  try {
    if (handle.driver === 'neon') {
      await migrateNeon(handle.db as Parameters<typeof migrateNeon>[0], { migrationsFolder });
    } else {
      await migratePg(handle.db, { migrationsFolder });
    }
  } finally {
    await handle.close();
  }
}
