---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-03T17:55:07Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Specification: FEAT-001 — Stories Data Model, Cloudinary Upload Surface & Core Stories API

## 1. Traceability
- **Roadmap Phase:** `PHASE-7` (`Stories (My Day), Chat Snapshots & Story Indicators`)
- **Specification ID:** `FEAT-001`
- **Batch Intake Origin:** `docs/changes/BATCH-001-stories-my-day.md` (approved `v2`, hash `f7821eb0`)
- **Depends On:** None (builds on implemented `PHASE-1`–`PHASE-6` foundation)
- **Project Context References:** Sections `4.7`, `4.8`, `4.9`, `4.10`, `4.13`, `7.1`, `7.2`; `docs/database/architecture.md` Sections `2.2`, `2.5`, `2.6`, `4.1`, `4.2`, `5.1`; `docs/database/erd.md`; `ADR-005`, `ADR-006`, `ADR-007`, `ADR-008`, `ADR-009`
- **Tier:** Tier 2 — Large Cohesive Full-SDD (hands off to `/agentic-plan FEAT-001` after approval)

### Verbatim Raw Request (Relevant Excerpt from `BATCH-001`)
> Implement a fully functional **Stories / My Day** feature inspired by Facebook Stories.
> - **Visibility:** Two options (`PUBLIC` visible to all authenticated users including non-friends; `PRIVATE` strictly author-only, inaccessible even to accepted friends; enforced on backend).
> - **Creating Stories:** Image-only uploads (no captions/overlays) and Text stories with exactly 3 decorative background styles; maximum **3 active stories** per user enforced safely under concurrent requests; automatic **24-hour expiration**; expired stories excluded even if scheduled cleanup has not run.
> - **Technical Requirements:** Proper backend authorization and validation, prevent direct API bypass of visibility, optimize story feed queries (avoid N+1), appropriate database indexes and constraints, and clean reuse of existing media/account architecture.

---

## 2. Objective & Scope

### In Scope
1. **Shared Domain Contracts (`packages/shared`):**
   - Extend `MEDIA_PURPOSES` (`'POST_IMAGE'`, `'AVATAR'`, `'STORY_IMAGE'`) and `NOTIFICATION_TYPES` (add `'STORY_HEART'`, `'STORY_REPLY'`).
   - Add story constants, enums, and limits in `packages/shared/src/constants.ts`:
     - `STORY_TYPES = ['IMAGE', 'TEXT']`
     - `STORY_VISIBILITIES = ['PUBLIC', 'PRIVATE']`
     - `STORY_BACKGROUNDS = ['OCEAN_BLUE', 'SUNSET_CORAL', 'MIDNIGHT_SLATE']`
     - `STORY_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp']` (no GIF)
     - `LIMITS.STORY_MAX_ACTIVE = 3`, `LIMITS.STORY_TTL_HOURS = 24`, `LIMITS.STORY_TEXT_MAX_LENGTH = 280`, `LIMITS.STORY_IMAGE_MAX_BYTES = 4 * 1024 * 1024`
   - Add Zod schemas (`createStorySchema`, `storyIdParamSchema`, `storyVisibilitySchema`, `storyBackgroundSchema`, updated `mediaPurposeSchema` and `mediaUploadMetadataSchema`).
   - Add `RATE_LIMIT_POLICIES.storiesCreate` in `@repo/shared/server`.
2. **PostgreSQL Drizzle Schema & SQL Migration (`packages/db`):**
   - Update `packages/db/src/schema/enums.ts`: extend `media_purpose_enum` (`'STORY_IMAGE'`), extend `notification_type_enum` (`'STORY_HEART'`, `'STORY_REPLY'`), add `story_type_enum`, `story_visibility_enum`, `story_background_enum`.
   - Create `packages/db/src/schema/stories.ts` defining `stories`, `story_reactions`, and `story_views` with all CHECK constraints, PKs, FKs, and required indexes.
   - Update `packages/db/src/schema/posts.ts` (`media_assets`: add `attached_story_id` nullable FK, update `media_assets_byte_size_check` & attachment CHECK constraints, add partial unique index on `attached_story_id`), `messaging.ts` (`messages`: add `has_story_snapshot` boolean + `story_id` nullable FK `ON DELETE SET NULL` + CHECK + partial index), `notifications.ts` (`notifications`: add `story_id` + `conversation_id` nullable FKs `ON DELETE CASCADE`), `relations.ts`, and `index.ts`.
   - Generate and verify an idempotent Drizzle SQL migration (`packages/db/drizzle/0002_stories_my_day.sql` + journal entry) cleanly migrating both fresh and existing `0001_initial_schema` databases.
3. **Cloudinary Upload Pipeline Extension (`apps/web`):**
   - Update `apps/web/src/lib/media-validation.ts`, `apps/web/src/lib/cloudinary.ts`, and `apps/web/src/lib/upload-route-handler.ts` to support `purpose: 'STORY_IMAGE'` (`<= 4 MB`, magic-byte verified `JPEG`/`PNG`/`WebP` only, strictly rejecting `GIF`, stored in `socialbook/stories/<ownerId>` with sanitized Cloudinary delivery transformations).
4. **Core Stories Domain Service & REST API (`apps/web`):**
   - `POST /api/stories` — create `IMAGE` or `TEXT` story with transactional `SELECT ... FROM users WHERE id = :authorId FOR UPDATE` concurrency lock enforcing `<= 3` active (`expires_at > now()`) stories, asset ownership & single-use attachment verification for `STORY_IMAGE`, immutable `expires_at = created_at + 24h`, CSRF origin check, Better Auth session guard, and Redis rate limiting.
   - `GET /api/stories/feed` — grouped active story tray for the authenticated viewer (own active stories + accepted friends' accessible stories + followed users' `PUBLIC` stories), excluding all expired (`expires_at <= now()`) and non-author `PRIVATE` stories, ordered: viewer's own group first (if active), then unseen groups newest-first, then seen groups newest-first, with zero N+1 queries.
   - `GET /api/stories/users/[username]` — active accessible stories slideshow for a specific user (enforcing `PUBLIC` vs author-only `PRIVATE` and `expires_at > now()`).
   - `GET /api/stories/[id]` — single story detail + sibling active slideshow context (strictly returning `401` if unauthenticated, `403` if `PRIVATE` and viewer is not author — even if accepted friends — `404` if not found, and `410 Gone` if expired when viewer would otherwise have access; never leaking private story existence or content).
   - `DELETE /api/stories/[id]` — early manual deletion by author only (`403` for non-authors), deleting story + linked `media_assets` row inside a transaction (immediately freeing 1 active slot; linked `messages.story_id` becomes `NULL` while preserving `has_story_snapshot = true`) and running best-effort Cloudinary deletion post-commit.
   - `POST /api/stories/[id]/view` — idempotent view recording into `story_views` (`ON CONFLICT DO NOTHING`) for accessible active stories (`403` on unauthorized `PRIVATE`, `410` on expired).
   - `GET /api/stories/[id]/views` — author-only viewer list & count (`403` for non-authors; uses `PUBLIC_USER_COLUMNS`, never exposing private emails).
   - Reusable server helper `getStoryRingStatusMap(db, viewerId, targetUserIds)` returning batched per-user status (`'none' | 'unseen' | 'seen'`) strictly enforcing `expires_at > now()` and `PUBLIC` vs author-only `PRIVATE` in a constant number of queries (ready for `FEAT-002` and `FEAT-004`).
5. **Hybrid Account Deletion Integration (`apps/web`):**
   - Update `apps/web/src/lib/account-deletion.ts` to verify all authored `stories`, `story_reactions`, `story_views`, and `STORY_IMAGE` `media_assets` (including Cloudinary cleanup) are hard-deleted on account deletion while any chat messages referencing those stories cleanly detach via `story_id = NULL` (`has_story_snapshot = true`).

### Out of Scope (Handled in Subsequent `PHASE-7` Specs)
- Story Tray, Story Creator modal, Slideshow Viewer UI, and `/stories/[id]` page UI (`FEAT-002`).
- Story Heart Reactions API/UI, Story Reply DM chat integration, Messenger Story Snapshots, and `STORY_HEART` / `STORY_REPLY` notifications (`FEAT-003`).
- Global `Avatar` blue/primary Story Ring rollout across Messenger/Profiles/Feed/Comments/Search and full 16-scenario Playwright E2E suite (`FEAT-004`).
- Post-publish editing of story text, media, or visibility (published stories are strictly immutable).

---

## 3. Functional Requirements

1. **Strict Authentication Boundary:**
   - Every `/api/stories/*` endpoint MUST call `requireApiSession` and reject unauthenticated requests with `401 Unauthorized` and `Cache-Control: no-store`.
   - Every state-changing endpoint (`POST`, `DELETE`) MUST enforce `assertSameOrigin` CSRF validation.
2. **Two Visibility Levels (Backend-Enforced Everywhere):**
   - `PUBLIC`: Accessible to any authenticated user (both accepted friends and non-friends).
   - `PRIVATE`: Accessible **strictly** to `story.authorId === viewerId`. Any other authenticated user — **including accepted friends and followers** — MUST be denied (`403 Forbidden` on direct single-story lookup/view; completely omitted from feed, user-stories list, and story-ring status checks).
3. **Image-Only vs Text-Only Story Creation:**
   - `IMAGE` story: Requires a valid `mediaAssetId` belonging to `viewerId`, with `purpose = 'STORY_IMAGE'`, not yet attached to any post or story (`attachedPostId IS NULL AND attachedStoryId IS NULL`). Must reject any non-null `textContent` or `backgroundStyle` (`400 Validation Error`).
   - `TEXT` story: Requires trimmed `textContent` of `1..280` characters and `backgroundStyle` in `('OCEAN_BLUE', 'SUNSET_CORAL', 'MIDNIGHT_SLATE')`. Must reject any non-null `mediaAssetId` (`400 Validation Error`).
4. **Concurrency-Safe 3-Active-Story Limit:**
   - Inside `db.transaction`: lock the author row (`SELECT id FROM users WHERE id = :authorId FOR UPDATE`), count `stories WHERE author_id = :authorId AND expires_at > :now`, and if `count >= 3`, reject with `409 Conflict` (`"You can have at most 3 active stories at a time. Wait for one to expire or delete an existing story."`).
   - Parallel simultaneous `POST /api/stories` calls from the same user MUST serialize on the author row lock so total active stories never exceed 3.
5. **Deterministic 24-Hour Expiration (Zero Cron Dependency):**
   - `expires_at` is computed authoritatively server-side as `new Date(createdAt.getTime() + 24 * 60 * 60 * 1000)`.
   - Every active story query (`feed`, `user stories`, `active cap count`, `ring status`, `view recording`) MUST filter `expires_at > now()` directly in SQL. Expired stories are never returned in active lists even if no background cleanup runs.
   - Expired story rows remain in PostgreSQL (not auto-deleted) so `FEAT-003` chat snapshots can deterministically distinguish `"Story expired"` (`story_id IS NOT NULL AND expires_at <= now()`) from `"Story unavailable"` (`story_id IS NULL` or unauthorized `PRIVATE`).
6. **Early Manual Story Deletion:**
   - `DELETE /api/stories/[id]` verifies `story.authorId === viewerId` (`403 Forbidden` otherwise; `404` if missing), deletes the `stories` row and any linked `media_assets` row inside a transaction, and executes best-effort `deleteCloudinaryAsset(publicId)` post-commit.
   - Deleting an active story immediately decrements the author's active story count, freeing a slot under the 3-story cap.
7. **Grouped Story Feed & View Recording:**
   - `GET /api/stories/feed` resolves the viewer's accepted friend IDs and followed user IDs (reusing `apps/web/src/lib/social-relationships.ts`), fetches all active (`expires_at > now()`) stories where:
     - `author_id = :viewerId` (both `PUBLIC` and `PRIVATE`), OR
     - `author_id IN (:friendIds ∪ :followedIds) AND visibility = 'PUBLIC'`.
   - Groups stories by author in ascending `created_at ASC, id ASC` slideshow order per author, attaching `hasViewed`, `viewCount` (for author's own stories, else `null`), `heartCount`, and `viewerHasHearted` via batched queries (constant query count, zero N+1).
   - Orders author groups: viewer's own group first (if active), then groups with `hasUnseen = true` sorted by `latestStoryCreatedAt DESC`, then groups with `hasUnseen = false` sorted by `latestStoryCreatedAt DESC`.
   - `POST /api/stories/[id]/view` inserts `(storyId, viewerId)` into `story_views` with `ON CONFLICT DO NOTHING`. (Author viewing own story is accepted idempotently without inflating non-author viewer list — or excluded from `GET /api/stories/[id]/views` so authors see *other* viewers.)
8. **Hybrid Account Deletion:**
   - Deleting a user account collects all `cloudinary_public_id`s from `media_assets WHERE owner_id = :userId` (already covers `STORY_IMAGE` since all uploads live in `media_assets`), cascades deletion of `stories`, `story_reactions`, and `story_views`, detaches `messages.story_id = NULL` (keeping `has_story_snapshot = true`), and triggers best-effort Cloudinary deletion post-commit.

---

## 4. Data & Interface Contracts

### 4.1 PostgreSQL Schema Additions (`packages/db`)
- **Enums (`packages/db/src/schema/enums.ts`):**
  - `media_purpose_enum`: `'POST_IMAGE' | 'AVATAR' | 'STORY_IMAGE'`
  - `notification_type_enum`: existing 8 + `'STORY_HEART' | 'STORY_REPLY'`
  - `story_type_enum`: `'IMAGE' | 'TEXT'`
  - `story_visibility_enum`: `'PUBLIC' | 'PRIVATE'`
  - `story_background_enum`: `'OCEAN_BLUE' | 'SUNSET_CORAL' | 'MIDNIGHT_SLATE'`
- **New Tables (`packages/db/src/schema/stories.ts`):**
  - `stories(id, author_id, type, visibility, media_asset_id, text_content, background_style, expires_at, created_at)`
    - `CHECK stories_type_fields_check`: `(type = 'IMAGE' AND media_asset_id IS NOT NULL AND text_content IS NULL AND background_style IS NULL) OR (type = 'TEXT' AND media_asset_id IS NULL AND text_content IS NOT NULL AND char_length(btrim(text_content)) BETWEEN 1 AND 280 AND background_style IS NOT NULL)`
    - `CHECK stories_expires_after_created_check`: `expires_at > created_at`
    - Partial unique index `stories_media_asset_uidx` on `(media_asset_id) WHERE media_asset_id IS NOT NULL`
    - Indexes: `stories_author_expires_created_idx (author_id, expires_at DESC, created_at ASC)`, `stories_expires_vis_author_idx (expires_at DESC, visibility, author_id)`
  - `story_reactions(story_id, user_id, created_at)` — PK `(story_id, user_id)`, index `(user_id, created_at DESC)`
  - `story_views(story_id, viewer_id, viewed_at)` — PK `(story_id, viewer_id)`, index `(viewer_id, story_id)`
- **Altered Tables:**
  - `media_assets`: add `attached_story_id uuid NULL REFERENCES stories(id) ON DELETE SET NULL`, update `media_assets_byte_size_check` to allow `STORY_IMAGE <= 4194304`, add `media_assets_single_owner_attach_check` (`NOT (attached_post_id IS NOT NULL AND attached_story_id IS NOT NULL)`), update attachment check for `STORY_IMAGE`, add partial unique index `media_assets_story_uidx` on `(attached_story_id) WHERE attached_story_id IS NOT NULL`. *(Using `ON DELETE SET NULL` on `attached_story_id` avoids a PostgreSQL FK cycle with `stories.media_asset_id`; `deleteStory` explicitly removes both rows transactionally.)*
  - `messages`: add `has_story_snapshot boolean NOT NULL DEFAULT false`, `story_id uuid NULL REFERENCES stories(id) ON DELETE SET NULL`, `CHECK (story_id IS NULL OR has_story_snapshot = true)`, partial index `messages_story_id_idx (story_id) WHERE story_id IS NOT NULL`.
  - `notifications`: add `story_id uuid NULL REFERENCES stories(id) ON DELETE CASCADE`, `conversation_id uuid NULL REFERENCES conversations(id) ON DELETE CASCADE`.

### 4.2 API Endpoints (`apps/web/src/app/api/stories/...`, all returning `Cache-Control: no-store`)

| Method & Route | Auth / CSRF / RL | Request Body / Params | Response (`2xx`) |
|---|---|---|---|
| `POST /api/uploads` | Session + CSRF + `uploads` RL | Multipart `file` + `purpose: 'STORY_IMAGE'` | `201` `{ asset: { id, purpose: 'STORY_IMAGE', secureUrl, mimeType, byteSize, width, height, createdAt } }` |
| `POST /api/stories` | Session + CSRF + `storiesCreate` RL | `{ type: 'IMAGE', visibility, mediaAssetId }` OR `{ type: 'TEXT', visibility, textContent, backgroundStyle }` | `201` `{ story: StoryItemDto, activeCount: number }` |
| `GET /api/stories/feed` | Session | — | `200` `{ ownGroup: StoryGroupDto \| null, groups: StoryGroupDto[], ownActiveCount: number, maxActiveStories: 3 }` |
| `GET /api/stories/users/[username]` | Session | `username` path param | `200` `{ group: StoryGroupDto \| null }` |
| `GET /api/stories/[id]` | Session | `id` UUID path param | `200` `{ story: StoryItemDto, group: StoryGroupDto }` (`403` unauthorized `PRIVATE`, `410` expired accessible, `404` missing) |
| `DELETE /api/stories/[id]` | Session + CSRF | `id` UUID path param | `200` `{ deleted: true, id: string, activeCount: number }` |
| `POST /api/stories/[id]/view` | Session + CSRF | `id` UUID path param | `200` `{ storyId: string, viewed: true, viewedAt: string }` |
| `GET /api/stories/[id]/views` | Session (Author only) | `id` UUID path param | `200` `{ storyId: string, totalViews: number, viewers: StoryViewerDto[] }` |

### 4.3 Core DTO Shapes (`apps/web/src/lib/story-types.ts`)
- `StoryAuthorDto`: `{ id, name, username, image }` (strictly public columns, never `email`)
- `StoryItemDto`: `{ id, authorId, type, visibility, imageUrl: string | null, imageWidth: number | null, imageHeight: number | null, textContent: string | null, backgroundStyle: StoryBackground | null, createdAt: string, expiresAt: string, hasViewed: boolean, heartCount: number, viewerHasHearted: boolean, viewCount: number | null }`
- `StoryGroupDto`: `{ author: StoryAuthorDto, isOwn: boolean, hasUnseen: boolean, latestStoryCreatedAt: string, stories: StoryItemDto[] }`
- `StoryViewerDto`: `{ user: StoryAuthorDto, viewedAt: string }`
- `StoryRingStatus`: `'none' | 'unseen' | 'seen'`

---

## 5. Edge Cases, Error Handling & Security

- **Zero Privacy Leakage on `PRIVATE` Stories:**
  - If User B (even an accepted friend!) calls `GET /api/stories/[privateStoryId]` or `POST /api/stories/[privateStoryId]/view` for User A's `PRIVATE` story (active OR expired), the server MUST return `403 Forbidden` before checking expiry so unauthorized callers cannot even probe whether a private story expired vs exists.
  - `GET /api/stories/users/[username]` and `getStoryRingStatusMap` MUST filter `(author_id = :viewerId OR visibility = 'PUBLIC') AND expires_at > now()`, ensuring a user with ONLY `PRIVATE` active stories returns `group: null` and ring status `'none'` for all other viewers (including friends).
- **Cross-User Media Asset Hijacking Prevention:**
  - `POST /api/stories` verifies `mediaAsset.ownerId === viewerId`, `mediaAsset.purpose === 'STORY_IMAGE'`, `mediaAsset.attachedPostId === null`, and `mediaAsset.attachedStoryId === null` inside the creation transaction (`403 Forbidden` if owned by another user; `409 Conflict` if already attached; `400 Bad Request` if wrong purpose).
- **Spoofed / Oversized / GIF Story Uploads:**
  - `validateImageUpload` checks magic bytes before Cloudinary is called, rejecting GIF (`415 Unsupported Media Type`), non-image/spoofed files (`415`), and payloads `> 4 MB` (`413 Payload Too Large`).
- **Concurrent Creation Race:**
  - Two or more simultaneous `POST /api/stories` calls when the author already has 2 active stories MUST allow exactly 1 (`201`) and reject the rest with `409 Conflict` via `SELECT ... FROM users WHERE id = :authorId FOR UPDATE`.
- **Self-Views Exclusion from Viewer List:**
  - Author viewing their own story does not inflate `viewCount` or appear in `GET /api/stories/[id]/views` (only `viewer_id <> story.author_id` counts toward author viewer counts/lists; own `hasViewed` is still tracked cleanly).
- **Sanitized Errors & No-Store Caching:**
  - All routes wrap errors in `handleApiError` and set `Cache-Control: no-store`; zero stack traces, SQL details, or private emails ever returned.

---

## 6. Acceptance Criteria

- [ ] Drizzle schema and SQL migration (`0002_stories_my_day.sql`) apply cleanly to both fresh and existing databases, enforcing `IMAGE` vs `TEXT` CHECK constraints, `STORY_IMAGE <= 4 MB`, `story_reactions` & `story_views` composite PKs, `messages.has_story_snapshot` + `story_id`, and `notifications.story_id` + `conversation_id`.
- [ ] `POST /api/uploads` accepts valid single-file `STORY_IMAGE` uploads (`<= 4 MB`, JPEG/PNG/WebP) and rejects GIFs (`415`), oversized files (`413`), and spoofed magic-byte payloads (`415`) before calling Cloudinary.
- [ ] `POST /api/stories` creates image-only stories (rejecting captions/text overlays) and text stories (`1..280` chars across all 3 background presets `OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`), and rejects cross-user or already-attached `mediaAssetId`s.
- [ ] Concurrent `POST /api/stories` requests strictly enforce the maximum of 3 active non-expired stories per user via transactional `FOR UPDATE` locking, returning `409 Conflict` on the 4th active story.
- [ ] Expired stories (`expires_at <= now()`) are excluded from `GET /api/stories/feed`, `GET /api/stories/users/[username]`, `getStoryRingStatusMap`, and active count checks, and return `410 Gone` on `GET /api/stories/[id]` / `POST /api/stories/[id]/view` (while rows remain retained in PostgreSQL).
- [ ] `PRIVATE` stories are strictly inaccessible (`403 Forbidden`) to all other authenticated users including accepted friends, never appear in feeds/user lists/ring status checks, and unauthenticated requests to all `/api/stories/*` routes return `401 Unauthorized`.
- [ ] `DELETE /api/stories/[id]` enforces author-only ownership (`403` for non-authors), immediately frees an active story slot, detaches linked `messages.story_id` cleanly, and triggers best-effort Cloudinary deletion.
- [ ] `POST /api/stories/[id]/view` and `GET /api/stories/[id]/views` idempotently track views, update `hasUnseen` / `getStoryRingStatusMap` (`'none' | 'unseen' | 'seen'`), and restrict viewer lists strictly to the story author without leaking emails.
- [ ] Hybrid Account Deletion (`deleteUserAccount`) hard-deletes all authored stories, story reactions, story views, and `STORY_IMAGE` Cloudinary assets while preserving other users' chat messages with `story_id = NULL`.
- [ ] Automated unit and PostgreSQL integration tests verify DB constraints, concurrency cap, 24h expiry, `PUBLIC` vs `PRIVATE` authorization (including friend denial), `STORY_IMAGE` upload validation, early deletion, view tracking, and account deletion.

---

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
