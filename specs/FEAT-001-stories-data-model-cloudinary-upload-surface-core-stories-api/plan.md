# Implementation Plan: FEAT-001 — Stories Data Model, Cloudinary Upload Surface & Core Stories API

## 1. Technical Approach

`FEAT-001` establishes the complete backend, database, media upload, authorization, and data-integrity foundation for SocialBook's **Stories (My Day)** epic (`PHASE-7`) while strictly following established monorepo patterns (`ADR-002`, `ADR-005`, `ADR-006`, `ADR-007`, `ADR-008`, `ADR-009`):

1. **Browser-Safe Shared Contracts (`packages/shared`):**
   - Extend `constants.ts` with `STORY_TYPES`, `STORY_VISIBILITIES`, `STORY_BACKGROUNDS`, `STORY_IMAGE_MIME_TYPES`, updated `MEDIA_PURPOSES` (`'STORY_IMAGE'`), updated `NOTIFICATION_TYPES` (`'STORY_HEART'`, `'STORY_REPLY'`), and `LIMITS` (`STORY_MAX_ACTIVE = 3`, `STORY_TTL_HOURS = 24`, `STORY_TEXT_MAX_LENGTH = 280`, `STORY_IMAGE_MAX_BYTES = 4_194_304`).
   - Add `ERROR_CODES.GONE` + `AppError.gone()` (`410 Gone`) in `errors.ts` so expired accessible stories return a clean, sanitized `410` response without leaking internal errors.
   - Add discriminated-union Zod schema `createStorySchema` (`type: 'IMAGE'` strictly forbidding `textContent`/`backgroundStyle`; `type: 'TEXT'` strictly forbidding `mediaAssetId`, enforcing trimmed `1..280` chars + 3 gradient presets) in `schemas/story.ts`, and update `schemas/media.ts` to validate `STORY_IMAGE` (`<= 4 MB`, `JPEG`/`PNG`/`WebP`, no GIF).
   - Add `RATE_LIMIT_POLICIES.storiesCreate` (`limit: 15`, `windowSeconds: 10 * 60`, `failureMode: 'open'`) in `server/rate-limiter.ts`.

2. **Relational Data Model & SQL Migration (`packages/db`):**
   - Add `story_type_enum`, `story_visibility_enum`, and `story_background_enum`, and extend `media_purpose_enum` & `notification_type_enum` in `schema/enums.ts`.
   - Define `stories`, `story_reactions`, and `story_views` in `schema/stories.ts` with UUIDv7 PKs, strict DB `CHECK` constraints (`stories_type_fields_check`, `stories_expires_after_created_check`), unique partial index on `stories.media_asset_id`, and composite indexes for active feed/ring queries and concurrency checks.
   - Extend `media_assets` (`attached_story_id` FK `ON DELETE SET NULL` to avoid circular cascade with `stories.media_asset_id`, updated byte-size and single-owner-attachment `CHECK`s, partial unique index `media_assets_story_uidx`), `messages` (`has_story_snapshot`, `story_id` `ON DELETE SET NULL`, CHECK + partial index), and `notifications` (`story_id`, `conversation_id` `ON DELETE CASCADE`) — preparing all schema columns once so `FEAT-002`–`FEAT-004` need zero extra migrations.
   - Author deterministic SQL migration `packages/db/drizzle/0002_stories_my_day.sql` and register it in `packages/db/drizzle/meta/_journal.json`.

3. **Cloudinary Upload Extension (`apps/web`):**
   - Extend `media-validation.ts` (`validateImageUpload`) to validate `purpose === 'STORY_IMAGE'` (`<= 4 MB`, magic-byte `JPEG`/`PNG`/`WebP` only, strictly rejecting `GIF` with `415`).
   - Extend `cloudinary.ts` (`getUploadPolicyForPurpose`) with `STORY_IMAGE` folder `socialbook/stories/<ownerId>`, `allowedFormats: 'jpg,png,webp'`, and responsive portrait limit transformation `c_limit,w_1440,h_2560,q_auto:good`.
   - Extend `media-assets.ts` with `verifyOwnedStoryAsset(db, { assetId, ownerId })` checking existence (`404`), owner (`403`), `purpose === 'STORY_IMAGE'` (`400`), and unattached (`attachedPostId === null && attachedStoryId === null`, else `409`).
   - Ensure `upload-route-handler.ts` initializes `attachedStoryId: null` cleanly.

4. **Stories Domain Service & Route Handlers (`apps/web`):**
   - Create `story-types.ts` (client/server-neutral DTOs, preset metadata constants) and `stories.ts` (authoritative Drizzle service):
     - **`createStory`:** Opens `db.transaction`, locks author row via `SELECT id FROM users WHERE id = :authorId FOR UPDATE`, counts active stories (`expires_at > now`), rejects with `409 Conflict` if `>= 3`, verifies & claims `mediaAssetId` (setting `media_assets.attached_story_id = storyId` after `stories` insert) for `IMAGE` stories, computes `expiresAt = createdAt + 24h`, and returns hydrated `StoryItemDto` + `activeCount`.
     - **Authorization Guard (`assertStoryAccessible`):** Always checks `PRIVATE` ownership FIRST (`story.visibility === 'PRIVATE' && story.authorId !== viewerId` → `403 Forbidden`), BEFORE checking expiry (`story.expiresAt <= now` → `410 Gone`), guaranteeing zero existence/expiry leakage on private stories even to accepted friends.
     - **`listStoryFeed`:** Reuses `getAcceptedFriendIds` and queries `follows` (`follower_id = viewerId`) to fetch all active (`expires_at > now`) stories for `viewerId` (all visibilities) and `(friendIds ∪ followedIds)` (`PUBLIC` only), batch-hydrates authors (`PUBLIC_USER_COLUMNS`), media URLs, `story_views`, and `story_reactions` in constant queries (zero N+1), groups by author (`created_at ASC, id ASC`), and orders: own group first (returned as `ownGroup`), then unseen groups newest-first, then seen groups newest-first.
     - **`getUserActiveStories` & `getStoryById`:** Strict `PUBLIC` vs author-only `PRIVATE` & `expires_at > now` enforcement.
     - **`deleteStory`:** Author-only transaction reading `mediaAssetId` & `cloudinaryPublicId`, deleting `stories` row and linked `media_assets` row (immediately freeing an active slot while `messages.story_id` cleanly becomes `NULL`), followed by post-commit best-effort `deleteCloudinaryAsset`.
     - **`recordStoryView` & `listStoryViews`:** Idempotent `ON CONFLICT DO NOTHING` view insert on accessible active stories; author-only `listStoryViews` excludes `viewer_id = story.author_id` and selects strictly `PUBLIC_USER_COLUMNS`.
     - **`getStoryRingStatusMap(db, viewerId, targetUserIds)`:** Batched 2-query helper (1 query for accessible active stories of `targetUserIds`, 1 query for viewer's `story_views` on those story IDs) returning `Record<string, 'none' | 'unseen' | 'seen'>` with zero N+1 queries.
   - Create thin factory-injected route handlers in `story-route-handlers.ts` (following `post-route-handlers.ts` / `messaging-route-handlers.ts` patterns with `assertSameOrigin`, `requireApiSession`, `checkRateLimit`, `handleApiError`, and `Cache-Control: no-store`) and wire 6 Next.js route files under `apps/web/src/app/api/stories/`.
   - Update `account-deletion.ts` documentation/tests to confirm `collectUserMediaPublicIds` + `DELETE FROM users` transactionally cascades `stories`, `story_reactions`, `story_views`, and `STORY_IMAGE` `media_assets` while detaching `messages.story_id = NULL` and cleaning Cloudinary assets post-commit.

---

## 2. Planned File Changes

### Create
- `packages/shared/src/schemas/story.ts` — Zod schemas for `storyTypeSchema`, `storyVisibilitySchema`, `storyBackgroundSchema`, `createStorySchema` (strict discriminated union rejecting image captions and text media), and `storyIdParamSchema`.
- `packages/shared/src/__tests__/story-schemas.test.ts` — Unit tests for story Zod schemas, `STORY_IMAGE` upload schema, and `AppError.gone()`.
- `packages/db/src/schema/stories.ts` — Drizzle definitions for `stories`, `story_reactions`, and `story_views` with all CHECK constraints, PKs, FKs, and indexes.
- `packages/db/drizzle/0002_stories_my_day.sql` — Idempotent PostgreSQL migration adding story enums, tables, constraints, indexes, and altering `media_assets`, `messages`, and `notifications`.
- `apps/web/src/lib/story-types.ts` — Pure TypeScript DTOs (`StoryAuthorDto`, `StoryItemDto`, `StoryGroupDto`, `StoryFeedResponseDto`, `StoryViewerDto`, `StoryRingStatus`) and gradient metadata map.
- `apps/web/src/lib/stories.ts` — Authoritative Stories domain service (`createStory`, `listStoryFeed`, `getUserActiveStories`, `getStoryById`, `deleteStory`, `recordStoryView`, `listStoryViews`, `getStoryRingStatusMap`).
- `apps/web/src/lib/story-route-handlers.ts` — Dependency-injected Next.js route handler factories for all `/api/stories/*` routes.
- `apps/web/src/app/api/stories/route.ts` — `POST /api/stories`.
- `apps/web/src/app/api/stories/feed/route.ts` — `GET /api/stories/feed`.
- `apps/web/src/app/api/stories/users/[username]/route.ts` — `GET /api/stories/users/[username]`.
- `apps/web/src/app/api/stories/[id]/route.ts` — `GET /api/stories/[id]` and `DELETE /api/stories/[id]`.
- `apps/web/src/app/api/stories/[id]/view/route.ts` — `POST /api/stories/[id]/view`.
- `apps/web/src/app/api/stories/[id]/views/route.ts` — `GET /api/stories/[id]/views`.
- `apps/web/src/__tests__/story-route-handlers.test.ts` — Unit tests for all `/api/stories/*` handlers (auth, CSRF, rate limits, validation, error codes, `Cache-Control: no-store`).
- `apps/web/src/__tests__/stories.integration.test.ts` — Live PostgreSQL integration tests covering DB constraints, concurrent 3-story cap (`Promise.all`), 24h expiry (`410` + feed exclusion), `PUBLIC` vs `PRIVATE` visibility (including accepted-friend denial), early delete + slot release, view tracking + ring statuses, and Hybrid Account Deletion cleanup.

### Modify
- `packages/shared/src/constants.ts` — Add `STORY_TYPES`, `STORY_VISIBILITIES`, `STORY_BACKGROUNDS`, `STORY_IMAGE_MIME_TYPES`, story `LIMITS`, `'STORY_IMAGE'` in `MEDIA_PURPOSES`, and `'STORY_HEART'`/`'STORY_REPLY'` in `NOTIFICATION_TYPES`.
- `packages/shared/src/errors.ts` — Add `ERROR_CODES.GONE` and `AppError.gone()`.
- `packages/shared/src/schemas/media.ts` — Allow `STORY_IMAGE` (`<= 4 MB`, JPEG/PNG/WebP only, no GIF).
- `packages/shared/src/schemas/index.ts` — Re-export `schemas/story.ts`.
- `packages/shared/src/server/rate-limiter.ts` — Add `RATE_LIMIT_POLICIES.storiesCreate`.
- `packages/db/src/schema/enums.ts` — Extend `media_purpose_enum` and `notification_type_enum`; add `story_type_enum`, `story_visibility_enum`, `story_background_enum`.
- `packages/db/src/schema/posts.ts` — Add `attachedStoryId` column, updated CHECK constraints, and `media_assets_story_uidx` on `mediaAssets`.
- `packages/db/src/schema/messaging.ts` — Add `hasStorySnapshot` and `storyId` columns, CHECK constraint, and partial index on `messages`.
- `packages/db/src/schema/notifications.ts` — Add `storyId` and `conversationId` columns on `notifications`.
- `packages/db/src/schema/relations.ts` — Wire Drizzle relations for `stories`, `story_reactions`, `story_views`, `mediaAssets`, `messages`, `notifications`, and `users`.
- `packages/db/src/schema/index.ts` — Export `stories`, `storyReactions`, `storyViews`, types, and add to `schema` map.
- `packages/db/drizzle/meta/_journal.json` — Register `0002_stories_my_day` migration entry.
- `packages/db/src/__tests__/schema.test.ts` — Update table/enum assertions to include `stories`, `story_reactions`, and `story_views`.
- `apps/web/src/lib/media-validation.ts` — Support `STORY_IMAGE` (`<= 4 MB`, no GIF, magic-byte validation).
- `apps/web/src/lib/cloudinary.ts` — Add `STORY_IMAGE` upload policy (`socialbook/stories/<ownerId>`, `jpg,png,webp`).
- `apps/web/src/lib/media-assets.ts` — Add `verifyOwnedStoryAsset` helper and enforce `attachedStoryId === null` in `verifyOwnedPostAssets`.
- `apps/web/src/lib/upload-route-handler.ts` — Initialize `attachedStoryId: null` on insert.
- `apps/web/src/lib/account-deletion.ts` — Update JSDoc/deletion workflow notes and ensure clean cascade handling for `stories` / `media_assets`.
- `apps/web/src/__tests__/media-validation.test.ts` — Add unit tests for `STORY_IMAGE` validation (accept JPEG/PNG/WebP `<=4 MB`, reject GIF `415`, reject `>4 MB` `413`, reject spoofed bytes `415`).
- `apps/web/src/__tests__/upload-route-handler.test.ts` — Add test confirming `POST /api/uploads` accepts `purpose=STORY_IMAGE`.

---

## 3. Data & Migration Plan

- **Migration File:** `packages/db/drizzle/0002_stories_my_day.sql`
- **Operations (PostgreSQL safe for both fresh & existing production Neon DB):**
  1. `ALTER TYPE "public"."media_purpose_enum" ADD VALUE IF NOT EXISTS 'STORY_IMAGE';`
  2. `ALTER TYPE "public"."notification_type_enum" ADD VALUE IF NOT EXISTS 'STORY_HEART';`
  3. `ALTER TYPE "public"."notification_type_enum" ADD VALUE IF NOT EXISTS 'STORY_REPLY';`
  4. Create enums `story_type_enum`, `story_visibility_enum`, `story_background_enum`.
  5. Create tables `stories`, `story_reactions`, `story_views` with PKs, FKs, CHECK constraints, and indexes.
  6. Alter `media_assets`: add `attached_story_id` FK (`ON DELETE SET NULL`), drop & recreate `media_assets_byte_size_check` and `media_assets_attachment_check`, add `media_assets_single_owner_attach_check`, and create `media_assets_story_uidx`.
  7. Alter `messages`: add `has_story_snapshot boolean NOT NULL DEFAULT false`, add `story_id uuid REFERENCES stories(id) ON DELETE SET NULL`, add `messages_story_snapshot_check`, create `messages_story_id_idx`.
  8. Alter `notifications`: add `story_id uuid REFERENCES stories(id) ON DELETE CASCADE`, add `conversation_id uuid REFERENCES conversations(id) ON DELETE CASCADE`.
- **Note on PostgreSQL `ALTER TYPE ... ADD VALUE`:** Execute enum additions cleanly at the top of the migration (Drizzle `migrate()` runs each `--> statement-breakpoint` statement; in PostgreSQL 12+, `ALTER TYPE ... ADD VALUE` inside a transaction is supported so long as the new enum value isn't referenced in a table CHECK constraint that evaluates existing data differently — wait: PostgreSQL forbids using a *newly added* enum value in a `CHECK` constraint inside the **exact same transaction** where `ALTER TYPE ... ADD VALUE` ran! Therefore, split `0002_stories_enums.sql` (adds the enum values in its own migration transaction) and `0003_stories_tables_and_links.sql` (creates tables & updated CHECK constraints using `'STORY_IMAGE'`)!). **Critical PostgreSQL safety catch!**

---

## 4. Verification & Test Strategy

| Acceptance Criterion (from `spec.md`) | Automated Verification |
|---|---|
| AC 1: Drizzle schema & migrations (`0002` + `0003`) enforce CHECKs, PKs, FKs, indexes on fresh & existing DB | `packages/db/src/__tests__/schema.test.ts` + live `migrateDb` + constraint assertions in `apps/web/src/__tests__/stories.integration.test.ts` |
| AC 2: `POST /api/uploads` accepts `STORY_IMAGE` (`<=4 MB`, JPEG/PNG/WebP), rejects GIF/oversized/spoofed | `packages/shared/src/__tests__/story-schemas.test.ts`, `apps/web/src/__tests__/media-validation.test.ts`, `apps/web/src/__tests__/upload-route-handler.test.ts` |
| AC 3: `POST /api/stories` creates image-only (rejecting captions) & 3-preset text stories (`1..280`), rejects cross-user/reused assets | `story-schemas.test.ts`, `story-route-handlers.test.ts`, `stories.integration.test.ts` |
| AC 4: Concurrent `POST /api/stories` strictly enforces max 3 active stories via `FOR UPDATE` (`409 Conflict` on 4th) | `Promise.all` concurrent creation test in `stories.integration.test.ts` |
| AC 5: Expired stories (`expires_at <= now()`) excluded from feed/user/ring/cap & return `410 Gone` while retained in DB | Time-injected `now` tests in `stories.integration.test.ts` |
| AC 6: `PRIVATE` stories return `403` to all other users including accepted friends; unauth returns `401` | Friend & non-friend privacy tests in `stories.integration.test.ts` + unauth tests in `story-route-handlers.test.ts` |
| AC 7: `DELETE /api/stories/[id]` enforces author ownership, frees active slot, detaches `messages.story_id`, cleans Cloudinary | `stories.integration.test.ts` + `story-route-handlers.test.ts` |
| AC 8: `POST /api/stories/[id]/view`, `GET /api/stories/[id]/views`, & `getStoryRingStatusMap` (`none`/`unseen`/`seen`, no emails) | `stories.integration.test.ts` + `story-route-handlers.test.ts` |
| AC 9: Hybrid Account Deletion hard-deletes authored stories/reactions/views/`STORY_IMAGE` assets & detaches `messages.story_id` | Account deletion integration test in `stories.integration.test.ts` |
| AC 10: Full repo quality gates (`test`, `typecheck`, `lint`, `build`) | `atool verify FEAT-001 --json` + `pnpm --filter @repo/web test:integration` (when `TEST_DATABASE_URL` available) |
