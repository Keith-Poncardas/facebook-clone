# Implementation Plan: P1-S2 — PostgreSQL Drizzle Schema, Constraints & Extensions

## 1. Technical Approach

### 1.1 Modular Drizzle ORM Schema (`packages/db/src/schema/`)
- Decompose the 15 PostgreSQL tables and 7 enums from `docs/database/architecture.md` and `docs/database/erd.md` into cohesive domain modules (`enums.ts`, `auth.ts`, `posts.ts`, `comments.ts`, `social.ts`, `messaging.ts`, `notifications.ts`, `relations.ts`, `index.ts`) using Drizzle ORM `0.45.x` array-based table extra config (`(table) => [...]`) for `check(...)`, `index(...)`, and `uniqueIndex(...)`.
- Handle circular foreign keys (`users.avatar_asset_id` → `media_assets.id` `ON DELETE SET NULL` and `media_assets.owner_id` → `users.id` `ON DELETE CASCADE`) using Drizzle's `(): AnyPgColumn => mediaAssets.id` deferred reference callback so TypeScript resolves cleanly and `drizzle-kit` emits the `ALTER TABLE` foreign key after both tables are created.
- Handle self-referencing foreign keys (`posts.shared_post_id` `ON DELETE SET NULL`, `comments.parent_comment_id` and `comments.root_comment_id` `ON DELETE CASCADE`) identically via `AnyPgColumn`.
- Define `pg_trgm` GIN indexes (`gin_trgm_ops`) on `users.username`, `users.name`, and partial `posts.content WHERE visibility = 'PUBLIC'`, preceded by a dedicated initial migration (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`) so fresh PostgreSQL databases apply all migrations cleanly in one pass.
- Export `PUBLIC_USER_COLUMNS` from `auth.ts` containing strictly safe public profile fields (`id`, `name`, `username`, `image`, `bio`, `createdAt`) and excluding `email`, `emailVerified`, `avatarAssetId`, `usernameChangedAt`, and `themePreference`.

### 1.2 Monotonic RFC 9562 UUIDv7 Generator (`packages/db/src/uuid.ts`)
- Implement `generateUuidV7()` using `node:crypto.randomBytes`:
  - 48-bit big-endian Unix millisecond timestamp
  - 4-bit version (`0x7`)
  - 12-bit monotonic `rand_a` sequence counter (incremented when multiple IDs are generated within the same millisecond, overflowing cleanly into timestamp + 1 if >4095 calls occur in 1 ms)
  - 2-bit RFC variant (`0b10`) + 62 bits of cryptographic randomness
- Attach `$defaultFn(generateUuidV7)` to all entity UUID primary keys.

### 1.3 Dual-Mode PostgreSQL Client Factory & Migration Runner
- **DB Environment Validation (`packages/db/src/env.ts`):** `parseDbEnv(rawEnv)` validates `DATABASE_URL` (`postgres://` or `postgresql://`) and optional `DATABASE_DIRECT_URL` (defaulting to `DATABASE_URL`), formatting errors via `@repo/shared` `formatZodEnvError('@repo/db', error)` so DB passwords/hosts never leak in crash logs.
- **Driver Detection & Client Factory (`packages/db/src/client.ts`):**
  - `detectDbDriver(connectionUrl)` returns `'neon'` when the hostname ends with `.neon.tech` and `'pg'` otherwise (with explicit `driver?: 'pg' | 'neon'` override).
  - `createDb({ connectionUrl, driver })` constructs either `drizzle-orm/node-postgres` (`pg.Pool`) or `drizzle-orm/neon-serverless` (`@neondatabase/serverless` `Pool`) with full `schema` & `relations` bound, returning `{ db, driver, close() }`. Both drivers support interactive SQL transactions (`db.transaction(...)`) and `SELECT ... FOR UPDATE`.
  - `getDb()` lazily creates and caches the process-default DB instance using `parseDbEnv(process.env)`.
- **Programmatic & CLI Migrations (`packages/db/src/migrate.ts`, `packages/db/src/migrate-cli.ts`, `packages/db/drizzle.config.ts`):**
  - Generate checked-in SQL migrations under `packages/db/drizzle/` using `drizzle-kit generate` (with `CREATE EXTENSION IF NOT EXISTS pg_trgm;` guaranteed to run before GIN trigram indexes).
  - `migrateDb(connectionUrl)` runs Drizzle's migrator against `packages/db/drizzle/` using `DATABASE_DIRECT_URL ?? DATABASE_URL`.

### 1.4 Idempotent Local Development Seed (`packages/db/src/seed.ts`, `packages/db/src/seed-cli.ts`)
- Guard `seedDatabase()` so execution fails fast if `NODE_ENV === 'production'`.
- Insert deterministic UUIDv7 fixtures with `onConflictDoNothing()` covering 4 users, independent friendships (accepted + pending) and follows, posts across `PUBLIC`/`FRIENDS`/`ONLY_ME` + a reshared post + `media_assets` metadata, a 3-level nested comment thread (including `replies_disabled = true`), post/comment likes, 1 `DIRECT` + 1 `GROUP` conversation with participants & messages, and deduplicated notifications.

### 1.5 Package & Root Scripts, Unit vs Integration Test Separation
- Keep `pnpm test` fast and database-free (running `packages/db/vitest.config.ts`, which excludes `*.integration.test.ts`).
- Add `packages/db/vitest.integration.config.ts` and `pnpm db:test:integration` (`pnpm --filter @repo/db test:integration`), which strictly requires `TEST_DATABASE_URL` pointing to a `*_test` database (failing loudly if unset or targeting a non-test DB), applies checked-in migrations from scratch, and exercises every database constraint, cascade/anonymization FK rule, `pg_trgm` query, and idempotent seed run.

## 2. Planned File Changes

### Create
- `packages/db/drizzle.config.ts` — Drizzle Kit config pointing `schema` to `src/schema/index.ts` and `out` to `drizzle/`
- `packages/db/src/uuid.ts` — RFC 9562 monotonic `generateUuidV7()` helper
- `packages/db/src/env.ts` — `parseDbEnv` / `getDbEnv` Zod validation using `@repo/shared` `formatZodEnvError`
- `packages/db/src/schema/enums.ts` — All 7 PostgreSQL enums
- `packages/db/src/schema/auth.ts` — `users` (+ `PUBLIC_USER_COLUMNS`), `sessions`, `accounts`, `verifications`
- `packages/db/src/schema/posts.ts` — `media_assets`, `posts`, `post_likes`
- `packages/db/src/schema/comments.ts` — `comments`, `comment_likes`
- `packages/db/src/schema/social.ts` — `friendships`, `follows`
- `packages/db/src/schema/messaging.ts` — `conversations`, `conversation_participants`, `messages`
- `packages/db/src/schema/notifications.ts` — `notifications`
- `packages/db/src/schema/relations.ts` — Complete Drizzle `relations(...)` across all 15 tables
- `packages/db/src/schema/index.ts` — Barrel exporting all tables, enums, relations, `PUBLIC_USER_COLUMNS`, and inferred types
- `packages/db/src/client.ts` — `detectDbDriver`, `createDb`, `getDb` dual-mode local `pg` / Neon `Pool` factory
- `packages/db/src/migrate.ts` — Programmatic `migrateDb(connectionUrl)` runner
- `packages/db/src/migrate-cli.ts` — CLI entrypoint for `pnpm db:migrate`
- `packages/db/src/seed.ts` — Production-guarded, idempotent `seedDatabase(db)` function
- `packages/db/src/seed-cli.ts` — CLI entrypoint for `pnpm db:seed`
- `packages/db/drizzle/*` — Checked-in initial SQL migration(s) (including `CREATE EXTENSION IF NOT EXISTS pg_trgm;`) and Drizzle journal metadata
- `packages/db/vitest.integration.config.ts` — Vitest config for real PostgreSQL integration tests
- `packages/db/src/__tests__/uuid.test.ts` — Unit tests for RFC 9562 UUIDv7 format & same-ms monotonicity
- `packages/db/src/__tests__/env.test.ts` — Unit tests for `parseDbEnv` validation & secret-free errors
- `packages/db/src/__tests__/client.test.ts` — Unit tests for `detectDbDriver` (local `pg` vs Neon)
- `packages/db/src/__tests__/schema.test.ts` — Unit tests verifying 15 tables, 7 enums, `PUBLIC_USER_COLUMNS` safety, and exports
- `packages/db/src/__tests__/schema.integration.test.ts` — Full PostgreSQL integration suite verifying migrations, `pg_trgm`, all `CHECK`/unique/partial-unique constraints, FK `CASCADE`/`SET NULL` behavior, and seed idempotency

### Modify
- `packages/db/package.json` — Add dependencies (`@repo/shared`, `drizzle-orm`, `pg`, `@neondatabase/serverless`, `zod`) and devDependencies (`drizzle-kit`, `@types/pg`, `dotenv`, `tsx`), plus `db:generate`, `db:migrate`, `db:seed`, `db:studio`, `test:integration` scripts
- `packages/db/vitest.config.ts` — Alias `@repo/shared` and exclude `*.integration.test.ts` from unit-only `pnpm test`
- `packages/db/tsconfig.build.json` — Exclude `drizzle.config.ts` and test files from production `dist/` emit
- `packages/db/src/index.ts` — Export complete `@repo/db` surface (preserving `DB_PACKAGE_READY`)
- `package.json` (root) — Add convenience root scripts (`db:generate`, `db:migrate`, `db:seed`, `db:test:integration`)
- `.env.example` — Add `TEST_DATABASE_URL` documentation under `PHASE 1 (P1-S2)`

## 3. Data & Migration Plan
- **New PostgreSQL Extension:** `pg_trgm` enabled via `CREATE EXTENSION IF NOT EXISTS pg_trgm;` prior to creating GIN trigram indexes.
- **New PostgreSQL Enums (7):** `theme_preference_enum`, `media_purpose_enum`, `post_visibility_enum`, `friendship_status_enum`, `conversation_type_enum`, `participant_role_enum`, `notification_type_enum`.
- **New PostgreSQL Tables (15):** `users`, `sessions`, `accounts`, `verifications`, `media_assets`, `posts`, `post_likes`, `comments`, `comment_likes`, `friendships`, `follows`, `conversations`, `conversation_participants`, `messages`, `notifications`.
- **Constraints & Indexes:** All explicit `CHECK` constraints, `UNIQUE` constraints, partial unique indexes, B-tree cursor/lookup indexes, and GIN `gin_trgm_ops` indexes from `docs/database/architecture.md` Sections 4.1 and 5.1.
- **Migration Execution:** Generated cleanly via `drizzle-kit generate`, checked into `packages/db/drizzle/`, and verified against a fresh PostgreSQL database via `migrateDb()`.

## 4. Verification & Test Strategy

| Acceptance Criterion (`spec.md` §6) | Automated Verification |
|---|---|
| 1. All 15 tables, 7 enums, Drizzle relations, inferred types, and `PUBLIC_USER_COLUMNS` exported | `packages/db/src/__tests__/schema.test.ts` + `pnpm typecheck` + `pnpm build` |
| 2. Monotonic RFC 9562 `generateUuidV7()` verified across rapid same-ms calls | `packages/db/src/__tests__/uuid.test.ts` (format, version `7`, variant bits, 2,000-call strict monotonicity) |
| 3. Secret-free `parseDbEnv`, `detectDbDriver`, and dual-mode `createDb`/`getDb` (`pg` & Neon `Pool`) | `packages/db/src/__tests__/env.test.ts` + `packages/db/src/__tests__/client.test.ts` |
| 4. Checked-in Drizzle SQL migrations apply cleanly to fresh PostgreSQL with `pg_trgm` and all indexes | `packages/db/src/__tests__/schema.integration.test.ts` (`migrateDb` + `pg_extension`/`pg_indexes` + trigram query assertions) |
| 5. Database constraints reject all invalid payloads listed in `spec.md` §6 | `packages/db/src/__tests__/schema.integration.test.ts` (explicit negative-case SQL rejection assertions for every listed constraint) |
| 6. FK `ON DELETE CASCADE` and `ON DELETE SET NULL` behaviors verified | `packages/db/src/__tests__/schema.integration.test.ts` (user delete → `messages.sender_id = NULL` & cascades; original post delete → `shared_post_id = NULL` with `is_share = true`) |
| 7. Seed script refuses production and runs idempotently across repeated calls | `packages/db/src/__tests__/schema.integration.test.ts` (prod guard test + double `seedDatabase()` row-count equality) |
| 8. `atool verify P1-S2 --json` and `pnpm db:test:integration` pass cleanly | Executed via `atool verify P1-S2 --json` and `pnpm db:test:integration` |
