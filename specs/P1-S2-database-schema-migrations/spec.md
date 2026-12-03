---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-01T16:26:14Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P1-S2 — PostgreSQL Drizzle Schema, Constraints & Extensions

## 1. Traceability
- **Roadmap Phase:** `PHASE-1` (*Monorepo Foundation, Data Layer & Core Infrastructure*)
- **Specification ID:** `P1-S2` (`database-schema-migrations`)
- **Depends On:** `P1-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 5 (Technology Stack — Drizzle ORM, Local PostgreSQL + pgAdmin, Neon PostgreSQL)
  - `docs/context/project-context.md` Section 7.2 (Performance & Maintainability — Cursor Pagination, Neon Pooling)
  - `docs/database/architecture.md` Sections 1–5 (Paradigm, 15 Entities, Access Patterns, Constraints, Indexes & Neon Considerations)
  - `docs/database/erd.md` (Canonical Entity Relationship Diagram)
  - `.agentic/memory/decisions.md` `ADR-002`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P1-S2`)

## 2. Objective & Scope

### Objective
Implement the complete, authoritative 15-table PostgreSQL relational schema in `packages/db` (`@repo/db`) using Drizzle ORM—including all 7 PostgreSQL enums, RFC 9562 UUIDv7 primary keys, explicit `CHECK` constraints, foreign keys, partial unique indexes, `pg_trgm` trigram search indexes, generated SQL migrations, a dual-mode local `pg` / Neon pooled PostgreSQL client factory, an idempotent local development seed script, and automated unit + PostgreSQL constraint integration tests.

### In Scope
- Drizzle ORM schema definitions in `packages/db/src/schema/` matching every table, column, nullability, default, enum, foreign-key action (`CASCADE` / `SET NULL`), `CHECK` constraint, and index in `docs/database/architecture.md` and `docs/database/erd.md`:
  - **Auth & Users:** `users`, `sessions`, `accounts`, `verifications`
  - **Media & Posts:** `media_assets`, `posts`, `post_likes`
  - **Comments:** `comments`, `comment_likes`
  - **Social Graph:** `friendships`, `follows`
  - **Messaging:** `conversations`, `conversation_participants`, `messages`
  - **Notifications:** `notifications`
- All 7 PostgreSQL enums: `theme_preference_enum`, `media_purpose_enum`, `post_visibility_enum`, `friendship_status_enum`, `conversation_type_enum`, `participant_role_enum`, `notification_type_enum`.
- Drizzle relational definitions (`relations(...)`) enabling type-safe relational queries across all 15 tables.
- Initial SQL migrations in `packages/db/drizzle/` generated via `drizzle-kit` (plus `CREATE EXTENSION IF NOT EXISTS pg_trgm;` before trigram GIN indexes), `drizzle.config.ts`, and programmatic migration runner (`migrateDb`).
- RFC 9562 monotonic UUIDv7 generator (`generateUuidV7()`) used as default PK generator across entity tables.
- Dual-mode PostgreSQL client factory (`createDb`, `getDb`, `detectDbDriver`) in `packages/db/src/client.ts`:
  - Uses `node-postgres` (`pg` `Pool` + `drizzle-orm/node-postgres`) for local PostgreSQL (pgAdmin) and standard Postgres URLs.
  - Uses `@neondatabase/serverless` (`Pool` + `drizzle-orm/neon-serverless`) for Neon PostgreSQL URLs (`*.neon.tech`) so interactive SQL transactions and `SELECT ... FOR UPDATE` work identically in both environments.
- Zod environment validation for `@repo/db` (`packages/db/src/env.ts`: `DATABASE_URL` required, `DATABASE_DIRECT_URL` optional defaulting to `DATABASE_URL`, formatted with `@repo/shared` `formatZodEnvError` without leaking credentials).
- Shared safe public user projection constant (`PUBLIC_USER_COLUMNS` excluding `email` and `emailVerified`) exported from `@repo/db` to enforce private-field protection across downstream specs.
- Idempotent development seed script (`packages/db/src/seed.ts`) with production-safety guard (`NODE_ENV === 'production'` refused).
- Root and package scripts for DB workflows (`db:generate`, `db:migrate`, `db:seed`, `db:studio`, `db:test:integration`).
- Automated Vitest unit tests (UUIDv7, DB env parsing, driver detection, schema export coverage) AND real PostgreSQL integration tests verifying migration application, `pg_trgm`, all key `CHECK`/unique/FK constraints, cascade/anonymization (`ON DELETE SET NULL`), and seed idempotency.

### Out of Scope
- Redis client wrapper, Pub/Sub bridge, rate limiter, or ephemeral Redis keyspace helpers (`P1-S3`).
- Better Auth runtime configuration, login/signup endpoints, or `apps/web` DB route integration (`P2-S1`).
- Application-level business services or HTTP API routes for posts, comments, friendships, messaging, notifications, or hybrid account deletion (`PHASE-2` through `PHASE-5`).
- `apps/web/src/lib/env.ts` requiring `DATABASE_URL` (deferred to `P2-S1` when `apps/web` begins querying PostgreSQL, keeping `apps/web` standalone smoke tests decoupled until then).
- Provisioning cloud Neon databases or pgAdmin containers.

## 3. Functional Requirements

### 3.1 UUIDv7 Primary Key Convention
1. Implement `generateUuidV7(): string` in `packages/db/src/uuid.ts` conforming to RFC 9562:
   - 48-bit big-endian Unix epoch milliseconds
   - 4-bit version nibble `0x7`
   - 12-bit monotonic sequence / random `rand_a` (incrementing monotonically when multiple IDs are generated within the same millisecond so cursor-pagination tie-breaking is strictly ordered)
   - 2-bit RFC variant (`0b10`) + 62 bits of cryptographic randomness (`node:crypto` `randomBytes`)
2. All entity primary keys (`users`, `sessions`, `accounts`, `verifications`, `media_assets`, `posts`, `comments`, `friendships`, `conversations`, `messages`, `notifications`) use PostgreSQL `uuid` with Drizzle `$defaultFn(generateUuidV7)`.

### 3.2 Complete 15-Table Relational Schema & Enums
1. **Enums:** Define all 7 PostgreSQL enums exactly as specified in `docs/database/architecture.md`:
   - `theme_preference_enum`: `'system'`, `'light'`, `'dark'`
   - `media_purpose_enum`: `'POST_IMAGE'`, `'AVATAR'`
   - `post_visibility_enum`: `'PUBLIC'`, `'FRIENDS'`, `'ONLY_ME'`
   - `friendship_status_enum`: `'PENDING'`, `'ACCEPTED'`
   - `conversation_type_enum`: `'DIRECT'`, `'GROUP'`
   - `participant_role_enum`: `'MEMBER'`, `'ADMIN'`
   - `notification_type_enum`: `'POST_LIKE'`, `'POST_COMMENT'`, `'COMMENT_REPLY'`, `'COMMENT_LIKE'`, `'POST_SHARE'`, `'FRIEND_REQUEST'`, `'FRIEND_ACCEPT'`, `'NEW_FOLLOWER'`
2. **Tables & Columns:** Match every table, column name (snake_case in PostgreSQL, camelCase in Drizzle TS properties), data type, length, nullability, default, and FK `ON DELETE` rule in `docs/database/architecture.md` Sections 2.1–2.6:
   - Circular FK handling between `users.avatar_asset_id` (`ON DELETE SET NULL`) and `media_assets.owner_id` (`ON DELETE CASCADE`) must resolve cleanly in both Drizzle TypeScript types and SQL migration execution order.
   - Self-referencing FKs (`posts.shared_post_id` `ON DELETE SET NULL`, `comments.parent_comment_id` `ON DELETE CASCADE`, `comments.root_comment_id` `ON DELETE CASCADE`) must resolve cleanly in Drizzle and PostgreSQL.
3. **Explicit Integrity Constraints (`docs/database/architecture.md` §4.1):**
   - `users`: `UNIQUE (email)`, `UNIQUE (username)`, `CHECK (username ~ '^[a-z0-9_]{3,30}$')`
   - `sessions`: `UNIQUE (token)`
   - `accounts`: `UNIQUE (provider_id, account_id)`
   - `media_assets`:
     - `UNIQUE (cloudinary_public_id)`
     - `CHECK (byte_size > 0 AND ((purpose = 'POST_IMAGE' AND byte_size <= 4194304) OR (purpose = 'AVATAR' AND byte_size <= 2097152)))`
     - `CHECK ((attached_post_id IS NULL AND display_order IS NULL) OR (attached_post_id IS NOT NULL AND purpose = 'POST_IMAGE' AND display_order BETWEEN 0 AND 3))`
     - Partial `UNIQUE (attached_post_id, display_order) WHERE attached_post_id IS NOT NULL`
   - `posts`:
     - `CHECK (content IS NULL OR char_length(content) <= 5000)`
     - `CHECK (shared_post_id IS NULL OR is_share = true)`
     - `CHECK (shared_post_id IS NULL OR shared_post_id <> id)`
   - `comments`:
     - `CHECK (depth BETWEEN 1 AND 3)`
     - `CHECK ((depth = 1 AND parent_comment_id IS NULL AND root_comment_id IS NULL) OR (depth > 1 AND parent_comment_id IS NOT NULL AND root_comment_id IS NOT NULL))`
     - `CHECK (content IS NULL OR char_length(content) <= 2000)`
     - `CHECK ((deleted_at IS NULL AND content IS NOT NULL AND author_id IS NOT NULL) OR (deleted_at IS NOT NULL AND content IS NULL))`
   - `friendships`:
     - `CHECK (user_low_id < user_high_id)`
     - `CHECK (requester_id IN (user_low_id, user_high_id))`
     - `UNIQUE (user_low_id, user_high_id)`
   - `follows`:
     - `PRIMARY KEY (follower_id, following_id)`
     - `CHECK (follower_id <> following_id)`
   - `conversations`:
     - `CHECK ((type = 'DIRECT' AND direct_pair_key IS NOT NULL AND name IS NULL) OR (type = 'GROUP' AND direct_pair_key IS NULL AND name IS NOT NULL))`
     - Partial `UNIQUE (direct_pair_key) WHERE direct_pair_key IS NOT NULL`
   - `messages`:
     - `CHECK (char_length(body) BETWEEN 1 AND 2000)`
   - `notifications`:
     - `CHECK (recipient_id <> actor_id)`
     - Partial `UNIQUE (recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`
4. **Indexes & Extensions (`docs/database/architecture.md` §5.1–5.2):**
   - Enable `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`) before creating trigram indexes.
   - Create every required B-tree, partial B-tree, partial unique, and GIN `pg_trgm` index listed in `docs/database/architecture.md` §5.1 (including GIN `gin_trgm_ops` on `users(username)`, `users(name)`, and partial GIN on `posts(content) WHERE visibility = 'PUBLIC'`).

### 3.3 Dual-Mode PostgreSQL Client Factory & Migrations
1. **DB Environment Validation (`packages/db/src/env.ts`):**
   - `parseDbEnv(rawEnv)` validates `DATABASE_URL` (required, `postgres://` or `postgresql://`) and `DATABASE_DIRECT_URL` (optional `postgres://`/`postgresql://`, defaulting to `DATABASE_URL`).
   - Uses `@repo/shared` `formatZodEnvError('@repo/db', error)` so database credentials are never echoed in error logs.
2. **Driver Detection & Client Factory (`packages/db/src/client.ts`):**
   - `detectDbDriver(connectionUrl)` returns `'neon'` when the URL hostname ends with `.neon.tech` (or when overridden via explicit option), otherwise `'pg'`.
   - `createDb({ connectionUrl, driver })` instantiates either `drizzle-orm/node-postgres` (`pg.Pool`) or `drizzle-orm/neon-serverless` (`@neondatabase/serverless` `Pool`) bound to the complete Drizzle `schema` and `relations`, returning `{ db, pool, driver, close() }`.
   - `getDb()` lazily initializes and caches the default singleton client using `parseDbEnv(process.env)`.
3. **Migrations (`packages/db/drizzle/` & `packages/db/src/migrate.ts`):**
   - Configure `packages/db/drizzle.config.ts` targeting `src/schema/index.ts` → `drizzle/` using `DATABASE_DIRECT_URL ?? DATABASE_URL`.
   - Export `migrateDb(connectionUrl)` using Drizzle's programmatic migrator against `packages/db/drizzle` so both CLI (`pnpm db:migrate`) and integration tests apply the exact same checked-in SQL migrations.

### 3.4 Idempotent Local Development Seed Script
1. Implement `seedDatabase(db)` and CLI entrypoint `packages/db/src/seed.ts` (`pnpm db:seed`).
2. Refuse execution if `process.env.NODE_ENV === 'production'` (fail fast with clear error).
3. Populate realistic, interconnected development data using deterministic UUIDv7 fixtures and `onConflictDoNothing()`:
   - 4 sample users with valid lowercase handles (`alice_dev`, `bob_builder`, `charlie_ops`, `dana_design`), bios, and `theme_preference` values
   - Independent social graph rows: accepted friendships + 1 pending friend request + asymmetric follows (explicitly demonstrating friends ≠ follows)
   - Sample posts across all 3 visibilities (`PUBLIC`, `FRIENDS`, `ONLY_ME`), a quote-shared post (`is_share = true`), attached `media_assets` metadata rows, and `post_likes`
   - 3-level nested comment thread (`depth` 1 → 2 → 3), including one comment with `replies_disabled = true`, plus `comment_likes`
   - 1 `DIRECT` conversation (with canonical `direct_pair_key`) and 1 `GROUP` conversation (`ADMIN` + `MEMBER` participants) with text-only messages
   - Sample notifications across multiple types including deduplicated `dedup_key` entries
4. Running `seedDatabase(db)` multiple times in succession produces zero errors and identical row counts.

### 3.5 Safe Public Projection Helper
- Export `PUBLIC_USER_COLUMNS` from `packages/db/src/schema/users.ts` containing strictly public profile columns (`id`, `name`, `username`, `image`, `bio`, `createdAt`) and excluding `email`, `emailVerified`, `avatarAssetId`, `usernameChangedAt`, and `themePreference`.

## 4. Data & Interface Contracts

### 4.1 Package Exports (`@repo/db`)
- **Schema tables & enums:** All 15 Drizzle `pgTable` exports, all 7 `pgEnum` exports, Drizzle `relations`, and inferred `$inferSelect` / `$inferInsert` types
- **Utilities & Client:** `generateUuidV7`, `parseDbEnv`, `detectDbDriver`, `createDb`, `getDb`, `migrateDb`, `seedDatabase`, `PUBLIC_USER_COLUMNS`, `DB_PACKAGE_READY` (retained for backward compatibility)
- **Root / Package Scripts:**
  - `pnpm db:generate` → `pnpm --filter @repo/db db:generate`
  - `pnpm db:migrate` → `pnpm --filter @repo/db db:migrate`
  - `pnpm db:seed` → `pnpm --filter @repo/db db:seed`
  - `pnpm db:test:integration` → runs PostgreSQL integration tests in `@repo/db`

### 4.2 Environment Variables
- `DATABASE_URL` (required by `@repo/db` runtime/migrations)
- `DATABASE_DIRECT_URL` (optional; preferred for migrations on Neon, defaults to `DATABASE_URL`)
- `TEST_DATABASE_URL` (optional for `pnpm test`; required by `pnpm db:test:integration` to isolate integration tests from development data)

## 5. Edge Cases, Error Handling & Security

- **Credential Protection in Logs:** `parseDbEnv` MUST NEVER print raw PostgreSQL connection strings or passwords in Zod validation error messages.
- **Test Database Isolation:** Integration tests MUST NEVER run against a non-test database URL accidentally; `schema.integration.test.ts` uses `TEST_DATABASE_URL` (validating the database name ends with `_test` or runs inside an isolated test schema/database) and cleans up test rows/schema cleanly.
- **Seed Safety Guard:** `seed.ts` MUST refuse to execute when `NODE_ENV === 'production'`.
- **Circular & Self-Referencing FKs:** `users.avatar_asset_id` ↔ `media_assets.owner_id`, `posts.shared_post_id` → `posts.id`, and `comments.parent_comment_id` / `root_comment_id` → `comments.id` must migrate cleanly on a brand-new empty PostgreSQL database without manual intervention.
- **UUIDv7 Same-Millisecond Monotonicity:** Generating 1,000+ UUIDv7 values in a tight synchronous loop must produce 100% unique, strictly ascending lexicographical values.
- **Better Auth Compatibility:** Table/column definitions for `users`, `sessions`, `accounts`, and `verifications` match `docs/database/architecture.md` §2.1 so `P2-S1` Better Auth Drizzle adapter integrates directly without schema rewrites.

## 6. Acceptance Criteria

- [ ] `packages/db` defines and exports all 15 PostgreSQL tables, 7 enums, Drizzle relations, inferred TypeScript types, and `PUBLIC_USER_COLUMNS` matching `docs/database/architecture.md` and `docs/database/erd.md`.
- [ ] `generateUuidV7()` generates valid RFC 9562 UUIDv7 strings that remain strictly monotonic and unique across high-frequency same-millisecond calls, verified by unit tests.
- [ ] `packages/db` provides Zod-validated `parseDbEnv` (secret-free errors), `detectDbDriver` (auto-detecting local `pg` vs Neon `*.neon.tech`), and `createDb`/`getDb` client factories supporting both local PostgreSQL (`node-postgres`) and Neon PostgreSQL (`@neondatabase/serverless` `Pool`).
- [ ] Checked-in Drizzle SQL migrations (`packages/db/drizzle/`) apply cleanly via `migrateDb` to a fresh PostgreSQL database with `pg_trgm` enabled and all required B-tree, partial unique, and GIN trigram indexes created.
- [ ] Automated PostgreSQL integration tests verify that database constraints reject: invalid `users.username` format, invalid `comments.depth` (`0` or `>3`), level-2/3 comments missing `root_comment_id`, soft-deleted comments with non-null content, self-follows, self-notifications, duplicate `notifications.dedup_key`, oversized `media_assets.byte_size` (`>4 MB` post / `>2 MB` avatar), duplicate `(attached_post_id, display_order)` / `display_order > 3`, uncanonical/duplicate `friendships` pairs, self-shared posts, malformed `conversations` (`DIRECT` vs `GROUP`), and empty or `>2000`-char `messages.body`.
- [ ] Automated PostgreSQL integration tests verify FK `ON DELETE CASCADE` and `ON DELETE SET NULL` behaviors (deleting a user anonymizes `messages.sender_id = NULL` and cascades `sessions`/`posts`/`friendships`/`follows`; deleting a shared original post sets `posts.shared_post_id = NULL` while preserving `is_share = true`).
- [ ] The seed script (`seedDatabase` / `pnpm db:seed`) refuses to run in `production` and populates realistic local development data idempotently across repeated runs (verified by integration test).
- [ ] `atool verify P1-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) and `pnpm db:test:integration` pass cleanly with zero errors.
