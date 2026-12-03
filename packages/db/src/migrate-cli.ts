import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { getDbEnv } from './env.js';
import { migrateDb } from './migrate.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../.env') });

async function main(): Promise<void> {
  const { DATABASE_DIRECT_URL } = getDbEnv();
  await migrateDb({ connectionUrl: DATABASE_DIRECT_URL });
  console.log('[@repo/db] Migrations applied cleanly.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
