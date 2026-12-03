# Implementation Tasks: P1-S2 — PostgreSQL Drizzle Schema, Constraints & Extensions

- [x] Task 1: Update `packages/db/package.json`, root `package.json`, `.env.example`, and `packages/db` Vitest/TypeScript configs with Drizzle ORM, `drizzle-kit`, `pg`, `@neondatabase/serverless`, `zod`, and DB workspace scripts; run `pnpm install`.
- [x] Task 2: Implement `packages/db/src/uuid.ts` (`generateUuidV7`), `packages/db/src/env.ts` (`parseDbEnv` / `getDbEnv`), and all 7 enums + 15 tables + constraints + indexes + `PUBLIC_USER_COLUMNS` + Drizzle `relations` under `packages/db/src/schema/`.
- [x] Task 3: Implement the dual-mode local `pg` / Neon `Pool` client factory (`packages/db/src/client.ts`), programmatic & CLI migration runner (`src/migrate.ts`, `src/migrate-cli.ts`, `drizzle.config.ts`), and complete `packages/db/src/index.ts` exports.
- [x] Task 4: Generate checked-in Drizzle SQL migrations under `packages/db/drizzle/` ensuring `CREATE EXTENSION IF NOT EXISTS pg_trgm;` executes prior to GIN trigram indexes, and inspect the generated SQL for exact alignment with `docs/database/architecture.md`.
- [x] Task 5: Implement the production-guarded, idempotent seed script (`packages/db/src/seed.ts`, `packages/db/src/seed-cli.ts`).
- [x] Task 6: Add unit tests (`uuid.test.ts`, `env.test.ts`, `client.test.ts`, `schema.test.ts`) covering UUIDv7 monotonicity, secret-free DB env validation, driver detection, and 15-table/7-enum/`PUBLIC_USER_COLUMNS` exports.
- [x] Task 7: Add PostgreSQL integration test suite (`packages/db/src/__tests__/schema.integration.test.ts` + `vitest.integration.config.ts`) verifying migrations, `pg_trgm`, every explicit `CHECK`/unique/partial-unique constraint, FK cascade/`SET NULL` behaviors, and seed idempotency against a local `*_test` PostgreSQL database.
- [x] Task 8: Run full verification (`atool verify P1-S2 --json` and `pnpm db:test:integration`), resolving any lint, typecheck, build, migration, or test issues.
