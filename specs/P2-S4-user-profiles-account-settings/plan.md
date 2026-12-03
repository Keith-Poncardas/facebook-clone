# Implementation Plan: P2-S4 — User Profiles, Avatar Management & Hybrid Account Deletion

## 1. Technical Approach

### 1.1 Architectural Boundaries & Reuse
- **Shared Contracts (`@repo/shared`):** Reuse `LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS` (`30`), `LIMITS.BIO_MAX_LENGTH` (`500`), `LIMITS.DISPLAY_NAME_MAX_LENGTH` (`100`), `LIMITS.AVATAR_IMAGE_MAX_BYTES` (`2_097_152`), `usernameSchema`, `updateProfileSchema`, `changePasswordSchema`, `uuidSchema`, `REDIS_KEYS` (`profileCache`, `unreadNotifications`, `betterAuthSession`), `REDIS_TTLS.PROFILE_CACHE_SECONDS` (`60`), `REDIS_CHANNELS` (`CONTROL_EVICT`, `CONTROL_DISCONNECT`), and `AppError`.
- **Database (`@repo/db`):** Reuse `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`, `bio`, `createdAt`) on ALL public profile queries so private fields (`email`, `emailVerified`, `usernameChangedAt`, `avatarAssetId`, `themePreference`) are never fetched or serialized. No schema migrations required.
- **Media & Redis (`P1-S3`, `P2-S3`):** Reuse `verifyOwnedAvatarAsset`, `collectUserMediaPublicIds` (`media-assets.ts`), `deleteCloudinaryAsset`, `deleteCloudinaryAssetsBestEffort` (`cloudinary.ts`), `publishRealtimeEvent` (`@repo/shared/server`), and `RATE_LIMIT_POLICIES.usernameChange`.
- **Auth & Session Cache (`P2-S1`, `P2-S2`):**
  - Extract a shared `apps/web/src/lib/session-cache.ts` (`syncUserFieldsInSessionCache` + `purgeUserSessionCache` + `invalidateProfileCache`) reused by `theme-route-handler.ts` and all `P2-S4` account mutations so Better Auth Redis session payloads stay immediately consistent without logging out active sessions on profile/avatar edits, and are purged immediately on password revocation / account deletion.
  - Extend `ActiveSession['session']` in `apps/web/src/lib/auth-guards.ts` to include `createdAt: Date` (sourced from Better Auth's session row) to verify the 10-minute fresh-session re-authentication window for Google OAuth-only account deletion.
  - Use `better-auth/crypto`'s native `verifyPassword` and `hashPassword` for credential password verification and updates so hashing remains 100% compatible with Better Auth sign-in.

### 1.2 Domain Services & Route Handlers
1. **Public Profile Service (`apps/web/src/lib/profiles.ts`) & `GET /api/users/[username]`:**
   - `getPublicProfileByUsername(username, deps?)`:
     - Normalizes and validates `username` via `usernameSchema`; returns `null` if invalid format.
     - Attempts Redis read (`REDIS_KEYS.profileCache(normalized)`); on miss or Redis error, queries PostgreSQL with `PUBLIC_USER_COLUMNS` and parallel indexed `count()` aggregates on `friendships` (`status = 'ACCEPTED'`), `follows` (`following_id` & `follower_id`), and `posts` (`visibility = 'PUBLIC'`).
     - Writes sanitized `PublicUserProfile` JSON to Redis with `EX 60` (best-effort) and returns it.
   - `GET /api/users/[username]` (`apps/web/src/app/api/users/[username]/route.ts`): returns `200 { profile }` or sanitized `404` (`AppError.notFound`).
2. **Account Settings Services (`apps/web/src/lib/account-settings.ts`):**
   - Pure cooldown helper: `computeUsernameCooldown(usernameChangedAt, now?)` returning `{ canChange, nextEligibleAt, retryAfterSeconds }` using `LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS` (`30` days).
   - `getAccountSettingsSummary(db, userId)`: returns full authenticated user settings summary (`id`, `name`, `username`, `email`, `image`, `bio`, `themePreference`, `usernameChangedAt`, `nextUsernameChangeAt`, `hasPassword`, `providers`).
   - `updateAccountProfile(deps, { userId, name?, username?, bio? })`:
     - Applies partial updates (`name`, `bio`) directly.
     - If `username` changed: enforces Redis `RATE_LIMIT_POLICIES.usernameChange`, 30-day cooldown (`429` with `Retry-After`), uniqueness (`409`, including PostgreSQL `23505` catch), sets `usernameChangedAt = now`, invalidates `cache:profile:<old>` & `cache:profile:<new>`, and syncs Redis session cache in place.
   - `updateAccountAvatar(deps, { userId, assetId })`:
     - When `assetId` is non-null, calls `verifyOwnedAvatarAsset(db, { assetId, ownerId: userId })`.
     - Inside a transaction, updates `users.image` & `users.avatar_asset_id` and deletes any superseded old `AVATAR` row from `media_assets` (returning `oldCloudinaryPublicId`).
     - Post-commit: best-effort `deleteCloudinaryAsset(oldPublicId)`, invalidates `cache:profile:<username>`, and refreshes Redis session cache (`image`).
   - `changeAccountPassword(deps, { userId, currentSessionId, currentPassword, newPassword })`:
     - Loads `accounts WHERE user_id = userId AND provider_id = 'credential'`; rejects Google-only users (`400`).
     - Verifies `currentPassword` via `verifyPassword`; rejects mismatch (`400`).
     - Hashes `newPassword` via `hashPassword`, updates `accounts.password`, revokes all other sessions (`id <> currentSessionId`) in PostgreSQL, and purges those revoked session tokens from Redis.
3. **Hybrid Account Deletion Service (`apps/web/src/lib/account-deletion.ts`):**
   - `REAUTH_FRESH_SESSION_WINDOW_MS = 10 * 60 * 1000` (10 minutes for Google OAuth-only users).
   - `deleteAccountSchema = z.object({ confirmText: z.literal('DELETE'), currentPassword: z.string().max(128).optional() })`.
   - `deleteUserAccountHybrid(deps, { userId, sessionCreatedAt, confirmText, currentPassword })`:
     - Verifies re-authentication BEFORE opening the destructive transaction:
       - If user has a `'credential'` account with password hash → requires valid `currentPassword` (`verifyPassword`), else throws `AppError.forbidden('Invalid password.')` (`403`).
       - Else (OAuth-only user) → requires `now - sessionCreatedAt <= REAUTH_FRESH_SESSION_WINDOW_MS`, else throws `AppError.forbidden('Please re-authenticate with Google before deleting your account.')` (`403`).
     - Single PostgreSQL transaction following `docs/database/architecture.md` §4.2:
       1. Collect user's `username`, all `media_assets.cloudinary_public_id`s (`collectUserMediaPublicIds`), and all `sessions.token`s.
       2. Find all `GROUP` `conversation_participants` for `userId`; for each group, lock `conversations` (`FOR UPDATE`), delete user's participant row, query remaining participants ordered by `joined_at ASC`: if `0` remain delete `conversations` row; else if none has `role = 'ADMIN'`, promote oldest remaining member to `'ADMIN'`. Record affected group `conversationId`s.
       3. Find all `DIRECT` conversation IDs where `userId` participates (for orphan cleanup after user delete).
       4. Bottom-up leaf comment deletion (`depth = 3`, then `depth = 2`, then `depth = 1`): delete authored comments with zero child rows referencing them via `parent_comment_id`. Then anonymize any remaining authored comments (which have active child replies): `SET author_id = NULL, content = NULL, deleted_at = now(), updated_at = now()`.
       5. `DELETE FROM users WHERE id = :userId` (cascading sessions, accounts, posts, media_assets, likes, friendships, follows, notifications, remaining participants; `ON DELETE SET NULL` anonymizing `messages.sender_id = NULL` and `posts.shared_post_id = NULL`).
       6. Delete any `DIRECT` conversations from step 3 that now have `0` remaining participants.
     - Post-commit (best-effort):
       1. Purge Redis session keys (`purgeUserSessionCache`), `cache:profile:<username>`, and `cache:unread:notif:<userId>`.
       2. Publish `rt:control:evict` (`reason: 'deleted'`) for each affected group and `rt:control:disconnect` (`reason: 'account_deleted'`) via `publishRealtimeEvent`.
       3. Call `deleteCloudinaryAssetsBestEffort(collectedPublicIds)`.
   - `DELETE /api/me/account` expires Better Auth session cookies (`better-auth.session_token` & `__Secure-better-auth.session_token`) on the `200` response.
4. **UI Pages & Components:**
   - `/u/[username]` (`apps/web/src/app/u/[username]/page.tsx`) + `apps/web/src/components/profile/profile-view.tsx`:
     - Safe public profile card (`Avatar`, display name, `@username`, bio, join date, 4 social stat counters, `"Edit Profile"` button for owner, `EmptyState` timeline section ready for `P3-S2`).
     - Calls `getServerSession()` (safe optional read) to render inside `<AppShell>` when signed in or `<PublicHeader />` when unauthenticated.
   - `/settings` (`apps/web/src/app/settings/page.tsx`) + `apps/web/src/components/settings/`:
     - `avatar-settings-card.tsx`: client file validation (`JPEG/PNG/WebP`, `<= 2 MB`), two-step upload (`POST /api/uploads` → `PATCH /api/me/avatar`), remove photo button, live preview & feedback.
     - `profile-settings-card.tsx`: display name, username (with 30-day cooldown status notice), and bio form (`PATCH /api/me/profile`).
     - `password-settings-card.tsx`: change password form (`POST /api/me/password`) or OAuth-only informational note.
     - `delete-account-card.tsx`: Danger Zone card + accessible `<Dialog>` requiring `"DELETE"` + password (or `"Re-authenticate with Google"` button redirecting back to `/settings?reauth=delete` for OAuth-only accounts), calling `DELETE /api/me/account` and navigating to `/auth/sign-in?deleted=1`.
   - `apps/web/src/app/auth/sign-in/page.tsx` & `sign-in-form.tsx`: display a calm confirmation banner when `?deleted=1` is present.

## 2. Planned File Changes

### Create
- `apps/web/src/lib/session-cache.ts` — Shared Better Auth Redis session cache updater (`syncUserFieldsInSessionCache`), session purger (`purgeUserSessionCache`), and profile cache invalidator (`invalidateProfileCache`).
- `apps/web/src/lib/profiles.ts` — Safe public profile query (`PUBLIC_USER_COLUMNS`), aggregate counts, and 60s Redis read cache.
- `apps/web/src/lib/account-settings.ts` — Cooldown logic (`computeUsernameCooldown`), `getAccountSettingsSummary`, `updateAccountProfile`, `updateAccountAvatar`, and `changeAccountPassword`.
- `apps/web/src/lib/account-deletion.ts` — Transactional Hybrid Delete + Anonymize service (`deleteUserAccountHybrid`) following `Database Architecture §4.2` + post-commit Redis Pub/Sub & Cloudinary cleanup.
- `apps/web/src/lib/account-route-handlers.ts` — Injectable route handler factories for `GET /api/users/[username]`, `PATCH /api/me/profile`, `PATCH /api/me/avatar`, `POST /api/me/password`, and `DELETE /api/me/account`.
- `apps/web/src/app/api/users/[username]/route.ts` — Public safe profile API endpoint.
- `apps/web/src/app/api/me/profile/route.ts` — Authenticated profile & username update endpoint.
- `apps/web/src/app/api/me/avatar/route.ts` — Authenticated avatar assignment & removal endpoint.
- `apps/web/src/app/api/me/password/route.ts` — Authenticated password change endpoint.
- `apps/web/src/app/api/me/account/route.ts` — Authenticated Hybrid Account Deletion endpoint.
- `apps/web/src/components/profile/profile-view.tsx` — Responsive profile header, bio, join date, social counts, and timeline placeholder component.
- `apps/web/src/app/u/[username]/page.tsx` — Public & authenticated `/u/[username]` profile page.
- `apps/web/src/components/settings/avatar-settings-card.tsx` — Avatar upload, replacement, and removal UI card.
- `apps/web/src/components/settings/profile-settings-card.tsx` — Display name, username (30-day cooldown), and bio editor card.
- `apps/web/src/components/settings/password-settings-card.tsx` — Password update card.
- `apps/web/src/components/settings/delete-account-card.tsx` — Danger Zone & re-authenticated confirmation `<Dialog>` for account deletion.
- `apps/web/src/app/settings/page.tsx` — Protected `/settings` page (`noindex, nofollow`, `requirePageSession('/settings')`).
- `apps/web/src/__tests__/account-settings.test.ts` — Unit tests for cooldown math, public profile projection, and all `/api/me/*` & `/api/users/[username]` route handlers (CSRF `403`, auth `401`, validation `400`, cooldown `429`, conflict `409`, wrong password `403`).
- `apps/web/src/__tests__/profile-settings-ui.test.tsx` — Component tests for `ProfileView` (verifying zero email rendering), `ProfileSettingsCard`, `PasswordSettingsCard`, and `DeleteAccountCard` dialog confirmation.
- `apps/web/src/__tests__/profiles-account.integration.test.ts` — Live PostgreSQL 18 + Upstash TLS Redis integration tests covering safe public profile projection, 30-day username cooldown & old-URL `404`, avatar ownership/replacement, password change, and full Hybrid Account Deletion (re-auth rejection, session revocation, group admin handoff, empty group/DM cleanup, leaf comment hard-delete vs parent comment anonymization, sent message `sender_id = NULL`, live Redis Pub/Sub `rt:control:evict` & `rt:control:disconnect`, and Cloudinary public ID collection).
- `apps/web/e2e/profile-settings.spec.ts` — Multi-viewport Playwright E2E suite verifying public `/u/[username]` (zero email exposure), profile & username update + old `/u/[old-username]` returning `404`, and account deletion flow with session invalidation.

### Modify
- `apps/web/src/lib/auth-guards.ts` — Add `createdAt: Date` to `ActiveSession['session']`.
- `apps/web/src/lib/theme-route-handler.ts` — Delegate Redis session cache update to shared `syncUserFieldsInSessionCache` in `session-cache.ts`.
- `apps/web/src/app/api/me/route.ts` — Extend `GET /api/me` response with `bio`, `usernameChangedAt`, `nextUsernameChangeAt`, `hasPassword`, and `providers`.
- `apps/web/src/app/auth/sign-in/page.tsx` & `apps/web/src/components/auth/sign-in-form.tsx` — Render optional `?deleted=1` confirmation banner after account deletion.
- `apps/web/src/components/layout/nav-items.ts` — Enable `prefetch: true` on `/settings` now that the route is implemented.

## 3. Data & Migration Plan
- **None.** All required tables, columns (`users.username_changed_at`, `users.avatar_asset_id`, `PUBLIC_USER_COLUMNS`), cascade/set-null FKs, and indexes already exist in `packages/db` from `P1-S2`.

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Method & Automated Tests |
|---|---|
| **AC-1 (Safe Public Profile Page & API)** | `account-settings.test.ts` + `profile-settings-ui.test.tsx` + `profiles-account.integration.test.ts` + Playwright `profile-settings.spec.ts` asserting `GET /api/users/[username]` & unauthenticated `/u/[username]` HTML render public metadata & counts, return `404` for unknown/retired handles, and never contain user `email` or auth provider fields. |
| **AC-2 (Profile Editing & 30-Day Username Cooldown)** | `account-settings.test.ts` + `profiles-account.integration.test.ts` + Playwright `profile-settings.spec.ts` verifying display name/bio/username updates, `429` + `Retry-After` on second username change within 30 days, `409` on duplicate handle, old `/u/[old-username]` returning `404`, and immediate Redis session consistency. |
| **AC-3 (Avatar Upload, Replacement & Removal)** | `account-settings.test.ts` + `profiles-account.integration.test.ts` verifying `verifyOwnedAvatarAsset` blocks cross-user (`403`) & `POST_IMAGE` (`400`), replaces old avatar & deletes superseded `media_assets` row + triggers best-effort Cloudinary deletion, and supports `{ assetId: null }` removal. |
| **AC-4 (Authenticated Password Change)** | `account-settings.test.ts` + `profiles-account.integration.test.ts` verifying current password check (`400` on wrong password or Google-only account), hash update, other-session revocation, and sign-in with the new password. |
| **AC-5 (Transactional Hybrid Account Deletion)** | `account-settings.test.ts` + `profiles-account.integration.test.ts` + Playwright `profile-settings.spec.ts` verifying rejection without password/fresh OAuth re-auth (`403`), immediate DB + Redis session revocation, group admin handoff to oldest member, empty group & DM deletion, bottom-up leaf comment hard-delete, parent comment anonymization (`author_id = NULL, content = NULL, deleted_at IS NOT NULL`), sent chat message preservation (`sender_id = NULL`), live Redis `rt:control:evict` & `rt:control:disconnect` delivery, and Cloudinary public ID cleanup collection. |
| **AC-6 (Responsive Settings & Profile UI)** | `profile-settings-ui.test.tsx` + Playwright `profile-settings.spec.ts` across `desktop-chromium` (`1280×720`) and `mobile-chromium` (`Pixel 5`, `393×851`) asserting `noindex` on `/settings`, zero horizontal overflow, Light/Dark styling, cooldown UI, and confirmation dialog UX. |
| **AC-7 (Automated Test Coverage)** | `atool verify P2-S4 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm web:test:integration`, and `pnpm test:e2e` all exit `0`. |
