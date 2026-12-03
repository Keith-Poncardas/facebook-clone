import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createDb } from './client.js';
import { getDbEnv } from './env.js';
import { seedDatabase } from './seed.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../.env') });

async function main(): Promise<void> {
  const { DATABASE_URL } = getDbEnv();
  const handle = createDb({ connectionUrl: DATABASE_URL });

  try {
    const result = await seedDatabase(handle.db);
    console.log('[@repo/db] Development seed completed idempotently:', result);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
