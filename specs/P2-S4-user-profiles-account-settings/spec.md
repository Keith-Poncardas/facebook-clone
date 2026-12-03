---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T04:27:09Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P2-S4 — User Profiles, Avatar Management & Hybrid Account Deletion

## 1. Traceability
- **Roadmap Phase:** `PHASE-2` (*Authentication, Profiles, Theme & App Shell*)
- **Specification ID:** `P2-S4` (`user-profiles-account-settings`)
- **Depends On:** `P2-S2` (`IMPLEMENTED`), `P2-S3` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.1 (Usernames / Handles — Unique URL-Safe `/u/[username]`, 30-Day Username Change Cooldown, Old URLs Return `404`, No Email Service in v1, Authenticated Password Change)
  - `docs/context/project-context.md` Section 4.4 (User Profiles — Dedicated `/u/[username]`, Safe Public Projection Never Exposing Email/Auth Data, No Cover Photos in v1)
  - `docs/context/project-context.md` Section 4.9 (Account Management & Data Retention — Immediate Hybrid Delete + Anonymize with Re-Authentication, Session Revocation, Redis Force-Disconnect, Cloudinary Cleanup)
  - `docs/context/project-context.md` Section 4.10 & Section 7.1 (Avatar Uploads via `P2-S3`, CSRF, Ownership Checks, Rate Limiting)
  - `docs/database/architecture.md` Section 2.1 (`users`, `PUBLIC_USER_COLUMNS`), Section 2.7 (`cache:profile:<username>`, `rt:control:evict`, `rt:control:disconnect`, `ba:session:<token>`), and Section 4.2 (Transactional Hybrid Account Deletion Order)
  - `.agentic/memory/decisions.md` `ADR-003`, `ADR-006`, `ADR-007`
  - `docs/roadmap/roadmap.yaml` (`P2-S4`)

## 2. Objective & Scope

### Objective
Deliver public and authenticated user profile pages (`/u/[username]`) backed strictly by the safe public projection (`PUBLIC_USER_COLUMNS`), comprehensive profile and account settings UI and APIs (`/settings`, profile editing, 30-day username cooldown, avatar upload/replacement/removal via `P2-S3`, password change), and immediate transactional Hybrid Delete + Anonymize account deletion following `docs/database/architecture.md` Section 4.2.

### In Scope
- **Safe Public Profile Service, API & Page (`apps/web/src/lib/profiles.ts`, `GET /api/users/[username]`, `/u/[username]`):**
  - Strictly selects `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`, `bio`, `createdAt`) — NEVER selecting or exposing `email`, `emailVerified`, `usernameChangedAt`, `avatarAssetId`, `themePreference`, or linked OAuth/credential data.
  - Computes indexed social counts (`friendsCount`, `followersCount`, `followingCount`, `publicPostsCount`) cleanly without N+1 queries.
  - Short-TTL Redis profile cache (`REDIS_KEYS.profileCache(username)`, `60s` TTL) with safe PostgreSQL fallback on Redis errors and explicit invalidation on profile/avatar/username edits and account deletion.
  - Invalid username formats or nonexistent/retired usernames return HTTP `404 Not Found` (`notFound()` on `/u/[username]`, sanitized `404` on `GET /api/users/[username]`).
  - Responsive `/u/[username]` page rendering inside `<AppShell>` for authenticated users (showing an `"Edit Profile"` link to `/settings` on own profile) and inside a clean public shell (`<PublicHeader />`) for unauthenticated visitors—with zero private user data serialized into HTML or RSC props.
- **Profile & Account Settings APIs (`apps/web/src/app/api/me/`):**
  - **Extend `GET /api/me`:** Return authenticated user's settings metadata (`id`, `name`, `username`, `email`, `image`, `bio`, `themePreference`, `usernameChangedAt`, `nextUsernameChangeAt`, `hasPassword`, `providers`) with `Cache-Control: no-store`.
  - **`PATCH /api/me/profile`:** CSRF-checked, session-guarded, Zod-validated (`updateProfileSchema`) editing of `name`, `bio`, and `username`:
    - Username changes enforce Redis `RATE_LIMIT_POLICIES.usernameChange` (`5` / `1 hr`, `failureMode: 'closed'`), the **30-day cooldown** (`LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS` → `429` + `Retry-After` + next eligible timestamp), and uniqueness (`409 Conflict`).
    - Sets `username_changed_at = now()`, invalidates both old and new `cache:profile:*` Redis keys, and refreshes Better Auth Redis session payloads in place so `AppShell` and `/api/me` reflect updates immediately.
  - **`PATCH /api/me/avatar`:** CSRF-checked, session-guarded avatar assignment (`{ assetId: uuid | null }`):
    - Attaching an uploaded avatar verifies ownership and `purpose = 'AVATAR'` via `verifyOwnedAvatarAsset` from `P2-S3` (`404`/`403`/`400`), updates `users.image` & `users.avatar_asset_id`, deletes the superseded `AVATAR` row from `media_assets`, and post-commit runs best-effort `deleteCloudinaryAsset(oldPublicId)`, invalidates `cache:profile:<username>`, and updates Better Auth Redis session payloads.
    - Passing `{ assetId: null }` removes the current avatar, deletes the old `AVATAR` row, and triggers best-effort Cloudinary deletion post-commit.
  - **`POST /api/me/password`:** CSRF-checked, session-guarded password change (`changePasswordSchema`) for credential accounts via Better Auth's password verification & hashing (`revokeOtherSessions: true`); rejects Google-only accounts cleanly (`400`).
  - **`DELETE /api/me/account`:** CSRF-checked, session-guarded immediate **Hybrid Delete + Anonymize** account deletion:
    - Mandatory explicit confirmation (`confirmText === 'DELETE'`) AND re-authentication:
      - Credential accounts MUST provide valid `currentPassword` (verified against stored hash; `401`/`403` on missing/wrong password).
      - Google OAuth-only accounts (no credential password) MUST have a freshly authenticated session (`session.createdAt` within the last `10 minutes`, verifiable after re-authenticating via Google OAuth; otherwise `403`).
    - Executes the exact 5-step transactional deletion order from `docs/database/architecture.md` Section 4.2:
      1. Collects all owned `media_assets.cloudinary_public_id`s, active `sessions.token`s, and current `username`.
      2. For every `GROUP` conversation where the user participates: locks the `conversations` row (`FOR UPDATE`), deletes the user's `conversation_participants` row, deletes empty groups (`0` remaining), or promotes the oldest remaining member (`joined_at ASC`) to `'ADMIN'` if no admin remains; records affected `conversationId`s.
      3. Bottom-up (`depth = 3` → `2` → `1`) hard-deletes authored leaf comments with zero child replies; anonymizes any remaining authored parent comments that have active child replies (`author_id = NULL, content = NULL, deleted_at = now()`).
      4. Deletes the `users` row (cascading `sessions`, `accounts`, `posts`, `media_assets`, `post_likes`, `comment_likes`, `friendships`, `follows`, `notifications`, remaining `conversation_participants`; `ON DELETE SET NULL` anonymizing `messages.sender_id = NULL` and `posts.shared_post_id = NULL`), and deletes any orphaned `DIRECT` conversations with `0` remaining participants.
      5. Post-commit (best-effort): purges Better Auth session keys & profile/unread caches from Redis, publishes `rt:control:evict` (`reason: 'deleted'`) for affected group chats and `rt:control:disconnect` (`reason: 'account_deleted'`), runs `deleteCloudinaryAssetsBestEffort(collectedPublicIds)`, and expires Better Auth session cookies on the HTTP response.
- **Settings UI (`/settings`, `noindex, nofollow`, guarded by `requirePageSession('/settings')`):**
  - Rendered inside `<AppShell>` with responsive mobile-first & desktop cards:
    - **Avatar Card:** Current `Avatar`, file picker (`JPEG/PNG/WebP <= 2 MB`), upload via `POST /api/uploads` + `PATCH /api/me/avatar`, and `"Remove photo"` action.
    - **Profile Info Card:** Display name, username (with 30-day cooldown indicator), and bio form calling `PATCH /api/me/profile`.
    - **Appearance Card:** `<ThemeToggle variant="segmented" />`.
    - **Password Card:** Change password form (for credential accounts; clear note for Google-only accounts).
    - **Danger Zone Card:** `"Delete Account"` button opening an accessible confirmation `<Dialog>` requiring `"DELETE"` + password (or fresh Google re-auth prompt for OAuth-only users) and redirecting to `/auth/sign-in?deleted=1` upon completion.
  - Enable Next.js `prefetch` on `/settings` links in `AppShell` (or keep safe navigation) and update `sign-in-form.tsx` to display a calm confirmation banner when `?deleted=1` is present.
- **Automated Tests:**
  - Unit & component tests covering safe public profile projection, 30-day username cooldown math, profile/avatar/password/delete route handlers (CSRF `403`, auth `401`, invalid inputs `400`, wrong password `403`, cooldown `429`, cross-user avatar `403`), and Settings UI components.
  - Live PostgreSQL + Upstash Redis integration test suite (`apps/web/src/__tests__/profiles-account.integration.test.ts`) verifying:
    - Public `/api/users/[username]` excludes `email` and private fields.
    - Username change updates `username_changed_at`, returns `404` on old username, and rejects a second change within 30 days (`429`).
    - Avatar update enforces ownership (`403` on foreign asset), replaces old asset row, and returns old `cloudinaryPublicId` for cleanup.
    - Password change verifies old password, updates hash, and allows sign-in with new password.
    - Hybrid Account Deletion rejects missing/wrong password (`403`), revokes all DB & Redis sessions immediately, publishes `rt:control:evict` & `rt:control:disconnect` on live Redis Pub/Sub, promotes oldest remaining group member to `'ADMIN'`, deletes empty groups & empty DMs, hard-deletes posts & leaf comments, anonymizes parent comments with replies (`author_id = NULL, content = NULL, deleted_at IS NOT NULL`), preserves sent chat messages with `sender_id = NULL`, and collects all owned Cloudinary public IDs for best-effort deletion.
  - Playwright E2E test (`apps/web/e2e/profile-settings.spec.ts`) across desktop & mobile viewports verifying public `/u/[username]` rendering (without exposing email), editing profile + username (and confirming old `/u/[old-username]` returns `404`), and account deletion flow redirecting to `/auth/sign-in` with session invalidated.

### Out of Scope
- Cover photo uploads (explicitly excluded from v1 per `project-context.md` §4.4 & §4.10).
- Friend request / Follow buttons and Friends/Followers lists on profiles (`P3-S1`).
- Rendering posts timeline on `/u/[username]` (`P3-S2`).
- Full SEO Open Graph tags, canonical URLs, `robots.txt`, and `sitemap.xml` (`P6-S1`).
- User blocking or platform-wide admin moderation (deferred to v2).
- New database migrations (all columns & tables already exist from `P1-S2`).

## 3. Functional Requirements

1. **Public Profile Lookup & Privacy Boundary (`/u/[username]`, `GET /api/users/[username]`):**
   - Lookup normalizes `username` to lowercase and validates against `usernameSchema`; malformed or unknown handles immediately return `404`.
   - Response and page props MUST contain ONLY safe public fields (`id`, `name`, `username`, `image`, `bio`, `createdAt`) and aggregate counts (`friendsCount`, `followersCount`, `followingCount`, `publicPostsCount`).
   - Private fields (`email`, `emailVerified`, `usernameChangedAt`, `avatarAssetId`, `themePreference`, `accounts` provider IDs/tokens) MUST NEVER appear in API JSON or unauthenticated `/u/[username]` HTML.

2. **Profile Editing & 30-Day Username Cooldown (`PATCH /api/me/profile`):**
   - Validates input against `@repo/shared` `updateProfileSchema` (`name` 1..100, `bio` 0..500 or null, `username` matching `^[a-z0-9_]{3,30}$`).
   - Submitting the user's own unchanged `username` MUST NOT consume the 30-day cooldown or trigger username rate limits.
   - Submitting a new `username`:
     - Enforces Redis `RATE_LIMIT_POLICIES.usernameChange`.
     - If `username_changed_at` exists and `Date.now() < username_changed_at + 30 days`, returns `429 Too Many Requests` with `Retry-After` header and clear next-available-date error message.
     - Rejects duplicate usernames with `409 Conflict`.
     - Updates `users.username`, sets `users.username_changed_at = now()`, invalidates Redis `cache:profile:<old>` and `cache:profile:<new>`, and updates cached Better Auth Redis session payloads in place.
     - Subsequent requests to `/u/<old-username>` and `GET /api/users/<old-username>` return `404 Not Found`.

3. **Avatar Upload, Replacement & Removal (`PATCH /api/me/avatar`):**
   - Setting a new avatar requires `{ assetId: "<uuid>" }`, calls `verifyOwnedAvatarAsset(db, { assetId, ownerId })` (rejecting non-owned assets with `403`, missing with `404`, and `POST_IMAGE` assets with `400`).
   - Updates `users.image` to `asset.secureUrl` and `users.avatar_asset_id` to `asset.id`; deletes the previously attached `AVATAR` row (if any) from `media_assets` and calls `deleteCloudinaryAsset(oldPublicId)` best-effort post-commit.
   - Passing `{ assetId: null }` clears `users.image` and `users.avatar_asset_id`, deletes the old `AVATAR` row, and triggers best-effort Cloudinary deletion post-commit.
   - Invalidates `cache:profile:<username>` and refreshes Better Auth Redis session payloads (`image`) in place.

4. **Password Change (`POST /api/me/password`):**
   - Validates `{ currentPassword, newPassword }` via `changePasswordSchema`.
   - Verifies the user has a `'credential'` account row (`400 Bad Request` for Google OAuth-only users).
   - Verifies `currentPassword` against the stored Better Auth scrypt hash (`400`/`401` on mismatch), updates the password hash via Better Auth, and revokes other active sessions.

5. **Immediate Hybrid Delete + Anonymize Account Deletion (`DELETE /api/me/account`):**
   - Requires explicit confirmation (`confirmText: 'DELETE'`) AND re-authentication:
     - Credential accounts: must verify `currentPassword` against `accounts.password` (`403` on missing/wrong password).
     - Google OAuth-only accounts: requires active session `createdAt` within the last `10 minutes` (`600_000 ms`); otherwise returns `403 Forbidden` with a clear prompt to re-authenticate with Google first.
   - Executes all DB mutations in a single atomic PostgreSQL transaction strictly following `docs/database/architecture.md` Section 4.2:
     - Group chat `FOR UPDATE` lock → participant removal → empty group deletion OR oldest-member (`joined_at ASC`) `'ADMIN'` handoff.
     - Bottom-up leaf comment hard-deletion (`depth = 3 → 2 → 1`) + parent comment anonymization (`author_id = NULL, content = NULL, deleted_at = now()`) for comments retaining active replies.
     - `DELETE FROM users WHERE id = :userId` (cascading personal data, sessions, accounts, posts, likes, friendships, follows, notifications, `media_assets`; anonymizing `messages.sender_id = NULL` and `posts.shared_post_id = NULL`) + cleanup of empty `DIRECT` conversations.
   - Post-commit (best-effort): purges Redis session/profile/unread keys, publishes `rt:control:evict` (per affected group) and `rt:control:disconnect` (`account_deleted`), deletes all collected Cloudinary assets via `deleteCloudinaryAssetsBestEffort`, and clears Better Auth session cookies.

## 4. Data & Interface Contracts

### 4.1 Database Entities (Existing from `P1-S2` — No Migration Required)
- `users` (`PUBLIC_USER_COLUMNS`, `username_changed_at`, `avatar_asset_id`, `image`, `bio`, `name`, `username`), `sessions`, `accounts`, `media_assets`, `posts`, `comments`, `friendships`, `follows`, `conversations`, `conversation_participants`, `messages`.

### 4.2 API Endpoints (All `Cache-Control: no-store` on `/api/me/*`)
- `GET /api/users/[username]` → `200` `{ profile: PublicUserProfile }` or `404`.
  ```ts
  export interface PublicUserProfile {
    id: string;
    name: string;
    username: string;
    image: string | null;
    bio: string | null;
    createdAt: string;
    counts: {
      friends: number;
      followers: number;
      following: number;
      publicPosts: number;
    };
  }
  ```
- `GET /api/me` → `200` `{ user: AccountProfileSummary }` (`401` if unauthenticated).
- `PATCH /api/me/profile` → `200` `{ user }` | `400` | `401` | `403` | `409` | `429` (`Retry-After`).
- `PATCH /api/me/avatar` → `200` `{ image: string | null, avatarAssetId: string | null }` | `400` | `401` | `403` | `404`.
- `POST /api/me/password` → `200` `{ updated: true }` | `400` | `401` | `403`.
- `DELETE /api/me/account` → `200` `{ deleted: true }` (clears session cookies) | `400` | `401` | `403`.

## 5. Edge Cases, Error Handling & Security

- **Zero Private-Data Leakage on Public Routes:** Both `GET /api/users/[username]` and `/u/[username]` construct responses exclusively from `PUBLIC_USER_COLUMNS`—automated tests assert `email` never appears in API JSON or rendered SSR HTML.
- **No Self-Lockout During Profile/Avatar Edits:** Updating `name`, `username`, `bio`, or `image` updates cached Better Auth `ba:session:<token>` payloads in place (preserving TTL), matching the `P2-S2` convention so users remain signed in with fresh metadata.
- **Comment Soft-Delete Check Constraint Compliance:** When anonymizing parent comments during account deletion, `UPDATE comments SET author_id = NULL, content = NULL, deleted_at = now(), updated_at = now()` satisfies `comments_soft_delete_check` (`deleted_at IS NOT NULL AND content IS NULL`). Note: if a user authored a Level-2 leaf reply under their OWN Level-1 comment and no other replies exist, bottom-up deletion (`depth = 3`, then `depth = 2`, then `depth = 1`) deletes the Level-2 leaf first so the Level-1 comment also becomes a leaf and is cleanly hard-deleted!
- **Simultaneous Username Race Condition:** Even if two users request the same available username simultaneously, PostgreSQL's `UNIQUE (username)` constraint (`23505`) is caught and mapped cleanly to `409 Conflict` (`"That username is already taken."`).
- **Best-Effort Post-Commit Side Effects:** Transient Redis or Cloudinary errors during post-commit cleanup after account deletion or avatar replacement are logged safely and never fail or roll back the completed user deletion.
- **CSRF & Re-Authentication:** All state-changing routes call `assertSameOrigin(request)` first; `DELETE /api/me/account` strictly blocks unverified requests without password or fresh Google OAuth re-authentication.

## 6. Acceptance Criteria

- [ ] **AC-1 (Safe Public Profile Page & API):** `/u/[username]` and `GET /api/users/[username]` render display name, username, avatar, bio, join date, and social counts (`friends`, `followers`, `following`, `publicPosts`) using `PUBLIC_USER_COLUMNS`, return HTTP `404` for unknown/retired handles, and NEVER expose private fields such as `email` or auth provider metadata in JSON or HTML.
- [ ] **AC-2 (Profile Editing & 30-Day Username Cooldown):** `PATCH /api/me/profile` updates display name, bio, and username (keeping Redis session cache consistent), enforces Redis rate limiting and the 30-day username cooldown (`429` + `Retry-After`), rejects duplicate handles (`409`), invalidates old/new profile caches, and ensures old `/u/[old-username]` URLs immediately return HTTP `404`.
- [ ] **AC-3 (Avatar Upload, Replacement & Removal):** `PATCH /api/me/avatar` verifies asset ownership & `AVATAR` purpose via `P2-S3` (`403` on cross-user asset, `400` on `POST_IMAGE`), updates `users.image` & `users.avatar_asset_id`, deletes superseded `media_assets` rows, triggers best-effort Cloudinary deletion post-commit, and supports avatar removal (`assetId: null`).
- [ ] **AC-4 (Authenticated Password Change):** `POST /api/me/password` validates current and new passwords (`8..128` chars), rejects Google-only accounts (`400`) and wrong current passwords (`400`/`401`), updates the Better Auth password hash, and allows sign-in with the new password.
- [ ] **AC-5 (Transactional Hybrid Account Deletion):** `DELETE /api/me/account` rejects unverified requests without explicit confirmation (`DELETE`) and re-authentication (valid password for credential accounts or fresh `<= 10 min` session for Google-only accounts), revokes all DB and Redis sessions immediately, promotes oldest remaining group member to `'ADMIN'` (or deletes empty groups/DMs), hard-deletes personal data/posts/leaf comments/Cloudinary assets, anonymizes parent comments with active replies (`[Comment deleted]` schema state) and sent chat messages (`sender_id = NULL`), and publishes Redis `rt:control:evict` & `rt:control:disconnect`.
- [ ] **AC-6 (Responsive Settings & Profile UI):** `/settings` (`noindex, nofollow`, guarded by `requirePageSession`) and `/u/[username]` render cleanly inside `AppShell` / `PublicHeader` across mobile and desktop viewports with zero horizontal overflow, full Light/Dark theme support, avatar upload/remove UX, 30-day username cooldown display, password change form, and confirmation `<Dialog>` for account deletion.
- [ ] **AC-7 (Automated Test Coverage):** All unit/component tests (`pnpm test`), lint, typecheck, production build (`atool verify P2-S4`), live PostgreSQL + Upstash Redis integration tests (`pnpm web:test:integration`), and multi-viewport Playwright E2E tests (`pnpm test:e2e`) pass cleanly.
