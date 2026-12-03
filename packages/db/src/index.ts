export {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  or,
  sql,
} from 'drizzle-orm';
export const DB_PACKAGE_READY = true as const;

export {
  closeDb,
  createDb,
  detectDbDriver,
  getDb,
  type CreateDbOptions,
  type Database,
  type DbClientHandle,
  type DbDriver,
} from './client.js';
export { dbEnvSchema, getDbEnv, parseDbEnv, type DbEnv } from './env.js';
export { DEFAULT_MIGRATIONS_FOLDER, migrateDb, type MigrateDbOptions } from './migrate.js';
export * from './schema/index.js';
export { SEED_FIXTURES, seedDatabase, type SeedResult } from './seed.js';
export { generateUuidV7 } from './uuid.js';
