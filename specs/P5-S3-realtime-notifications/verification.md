# Verification Report: P5-S3 — Real-Time In-App Notification System

## 1. Acceptance Criteria Audit

- [x] **AC-1 (All 8 Social Triggers Persist & Push Live):** Every one of the 8 social triggers (`POST_LIKE`, `POST_COMMENT`, `COMMENT_REPLY`, `COMMENT_LIKE`, `POST_SHARE`, `FRIEND_REQUEST`, `FRIEND_ACCEPT` including atomic reciprocal auto-accept, and `NEW_FOLLOWER`) persists a `notifications` row in PostgreSQL with accurate `recipient_id`, `actor_id`, `type`, `post_id`, and `comment_id`, and publishes a validated `rt:events:notification` event delivered live as `notification:new` to online recipients without page refresh.
  - *Evidence:*
    - Shared contract: `packages/shared/src/realtime.ts` (`realtimeNotificationPayloadSchema`, `realtimeNotificationEventSchema`, `SOCKET_EVENTS.NOTIFICATION_NEW`) and `apps/realtime/src/pubsub-bridge.ts` (`rt:events:notification` → `io.to(user:<recipientId>).emit('notification:new')`).
    - Domain service: `apps/web/src/lib/notifications.ts` (`createNotification`, `createNotificationSafely`) wired into `apps/web/src/lib/posts.ts` (`likePost`, `sharePost`), `apps/web/src/lib/comments.ts` (`createComment`, `likeComment`), `apps/web/src/lib/friendships.ts` (`sendFriendRequest` for `REQUEST_SENT` + `AUTO_ACCEPTED`, `acceptFriendRequest`), and `apps/web/src/lib/follows.ts` (`followUser`).
    - Live PostgreSQL + Redis integration test: `apps/web/src/__tests__/notifications.integration.test.ts` (`persists all 8 social triggers (including reciprocal friend auto-accept) and publishes live rt:events:notification events` — **PASSED**).
    - Multi-browser Playwright E2E: `apps/web/e2e/notifications.spec.ts` (`desktop-chromium` & `mobile-chromium` verifying live badge increment on `/feed` and live prepending on `/notifications` without refresh — **2/2 PASSED**).

- [x] **AC-2 (Self-Suppression & Chat Separation):** Self-triggered actions never create a `notifications` row or publish `rt:events:notification`, and direct/group chat messages never create bell notifications.
  - *Evidence:*
    - `apps/web/src/lib/notifications.ts` (`createNotification` short-circuits when `actorId.toLowerCase() === recipientId.toLowerCase()` alongside DB `notifications_no_self_check`); `apps/web/src/lib/messaging.ts` (`sendConversationMessage` never writes to `notifications`).
    - Unit test: `apps/web/src/lib/__tests__/notifications.test.ts` (`short-circuits self-triggered notifications before touching PostgreSQL or Redis` — **PASSED**).
    - Live integration test: `apps/web/src/__tests__/notifications.integration.test.ts` (`suppresses self-triggered notifications and never generates bell notifications for chat messages` — **PASSED**).

- [x] **AC-3 (Toggle-Spam Deduplication):** Repeatedly toggling `POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, or `FRIEND_REQUEST` between the same actor, recipient, and target produces at most one `notifications` row and one live push with zero unhandled unique-constraint errors.
  - *Evidence:*
    - `apps/web/src/lib/notifications.ts` (`buildNotificationDedupKey`, `.onConflictDoNothing().returning()` against PostgreSQL `notifications_dedup_uidx`, skipping Redis invalidation and Pub/Sub publish on conflict).
    - Unit test: `apps/web/src/lib/__tests__/notifications.test.ts` (`builds deterministic dedup keys only for the 4 toggleable notification types` — **PASSED**).
    - Live integration test: `apps/web/src/__tests__/notifications.integration.test.ts` (`deduplicates toggle-spam cycles (POST_LIKE, COMMENT_LIKE, NEW_FOLLOWER, FRIEND_REQUEST) to 1 DB row and 1 live push` — **PASSED**).

- [x] **AC-4 (Redis Unread Count Cache & Invalidation):** `getUnreadNotificationsCount` caches unread counts at `cache:unread:notif:<userId>` (TTL `300s`), serves subsequent reads from cache, invalidates on insert, single mark-as-read, mark-all-as-read, and account deletion, and falls back gracefully to PostgreSQL on Redis outage.
  - *Evidence:*
    - `apps/web/src/lib/notifications.ts` (`getUnreadNotificationsCount`, `invalidateUnreadNotificationsCache`, `writeUnreadNotificationsCache`) and `apps/web/src/lib/account-deletion.ts` (`REDIS_KEYS.unreadNotifications` purge).
    - Unit tests: `apps/web/src/lib/__tests__/notifications.test.ts` (cache hit skips DB, cache miss sets `EX 300`, Redis outage degrades gracefully to PostgreSQL — **PASSED**).
    - Live integration test: `apps/web/src/__tests__/notifications.integration.test.ts` (verifies Redis key value, TTL `<= 300s`, and live invalidation/sync across insert, single read, and mark-all-read — **PASSED**).

- [x] **AC-5 (Cursor-Paginated Notifications API & Zero N+1):** `GET /api/notifications` supports keyset pagination (`(created_at DESC, id DESC)`) with `filter=all|unread`, zero duplicate/skipped items across pages, `PUBLIC_USER_COLUMNS` actor projection (zero `email` leakage), batched actor/post/comment hydration with visibility/soft-delete redaction, and `Cache-Control: no-store`.
  - *Evidence:*
    - `packages/shared/src/schemas/notification.ts`, `apps/web/src/lib/notifications.ts` (`listNotifications`), `apps/web/src/lib/notification-route-handlers.ts`, and `apps/web/src/app/api/notifications/route.ts`.
    - Unit & integration tests: `apps/web/src/lib/__tests__/notifications.test.ts` and `apps/web/src/__tests__/notifications.integration.test.ts` (3-page cursor traversal verifying 5 unique items, zero email leak, `unread` filter, and `Cache-Control: no-store` — **PASSED**).

- [x] **AC-6 (Read Mutations, Authorization & CSRF):** `PATCH /api/notifications/[id]/read` and `POST /api/notifications/read-all` enforce Better Auth session checks (`401`), same-origin CSRF checks (`403`), Zod UUID validation (`400`), and strict recipient ownership (`403` on cross-user access, `404` on nonexistent ID), updating `is_read` and `read_at` idempotently and returning accurate `unreadCount`.
  - *Evidence:*
    - `apps/web/src/lib/notifications.ts` (`markNotificationRead`, `markAllNotificationsRead`), `apps/web/src/lib/notification-route-handlers.ts`, `apps/web/src/app/api/notifications/[id]/read/route.ts`, and `apps/web/src/app/api/notifications/read-all/route.ts`.
    - Unit tests (`notifications.test.ts`: `401`, `403` CSRF, `400` bad UUID, `403` forbidden, `200` no-store) and live integration tests (`notifications.integration.test.ts`: cross-user `403`, missing `404`, idempotent `readAt`, `markAllNotificationsRead` — **PASSED**).

- [x] **AC-7 (Real-Time UI, Deep-Links & AppShell Badges):** Authenticated `/notifications` (`noindex, nofollow`, `prefetch: true`) renders `All`/`Unread` tabs, live `notification:new` prepending without refresh, single mark-as-read, mark-all-as-read, cursor `"Load more"`, Facebook-style notification sound + persistent mute toggle, full-bleed mobile native sheet without horizontal overflow, and O(1) focused comment deep-links (`/posts/[id]?comment=[id]#comment-[id]` with smooth scroll + temporary highlight pulse); `AppShell` renders SSR + live-synced unread badges across desktop and mobile navigation in Light and Dark modes.
  - *Evidence:*
    - `apps/web/src/app/notifications/page.tsx`, `apps/web/src/components/notifications/notifications-view.tsx`, `apps/web/src/components/layout/app-shell.tsx`, `apps/web/src/components/layout/nav-items.ts`, `apps/web/src/lib/notification-sound.ts`, `apps/web/src/lib/comments.ts` (`focusCommentId`), `apps/web/src/components/comments/comment-section.tsx` & `comment-item.tsx`, and all 7 authenticated `AppShell` SSR pages.
    - Component & unit tests: `apps/web/src/components/notifications/__tests__/notifications-view.test.tsx` (`3/3`), `apps/web/src/__tests__/app-shell.test.tsx` (`3/3`), `apps/web/src/lib/__tests__/notification-sound.test.ts` (`2/2`) — **PASSED**.
    - Playwright E2E: `apps/web/e2e/notifications.spec.ts` (`2/2` on `desktop-chromium` & `mobile-chromium`, verifying live badge, live prepend, mark-one, mark-all, zero mobile overflow, and highlighted `#comment-<id>` deep-link — **PASSED**).

- [x] **AC-8 (Automated Verification):** Unit/RTL tests, live PostgreSQL + Redis integration tests, multi-browser Playwright E2E tests (desktop + mobile), and `atool verify P5-S3 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) all pass cleanly.
  - *Evidence:* See Section 3 below.

## 2. Design Compliance Audit
- **Status:** `N/A — workflow.design.enabled is false (no docs/design/design-system.md)`
- **Visual & Accessibility Checks Applied:** Built strictly with existing `shadcn/ui` primitives and OKLCH Light/Dark CSS tokens in `apps/web/src/app/globals.css`. Verified responsive desktop rounded card vs mobile full-bleed native sheet (`mobileFlush`), zero horizontal overflow on `393x851` mobile viewport in Playwright, touch-friendly controls, accessible `role="tablist"` / `aria-selected` / `aria-pressed` / `aria-label` attributes, and zero React console errors.

## 3. Automated Check Results (`atool verify P5-S3 --json`)

| Check | Command | Status | Notes |
|---|---|---|---|
| Test | `pnpm test` | **PASSED** (`exit_code: 0`, `33.82s`) | 63 test files / 254 tests passed across `@repo/shared` (11 files / 44), `@repo/db` (5 / 13), `@repo/realtime` (3 / 20), and `@repo/web` (44 / 177) |
| Lint | `pnpm lint` | **PASSED** (`exit_code: 0`, `17.87s`) | 0 ESLint errors across all 4 workspace packages |
| Typecheck | `pnpm typecheck` | **PASSED** (`exit_code: 0`, `30.60s`) | 0 TypeScript errors across all 4 workspace packages |
| Build | `pnpm build` | **PASSED** (`exit_code: 0`, `25.99s`) | `@repo/shared`, `@repo/db`, `@repo/realtime`, and Next.js 16.4.6 `@repo/web` built cleanly (`/notifications` + all 4 `/api/notifications*` routes verified) |
| Live Integration | `pnpm --filter @repo/web test:integration -- src/__tests__/notifications.integration.test.ts` | **PASSED** (`exit_code: 0`, `6.72s`) | 4/4 tests passed against live PostgreSQL (`*_test`) + live Redis Pub/Sub & cache |
| Playwright E2E | `pnpm --filter @repo/web test:e2e -- e2e/notifications.spec.ts e2e/posts.spec.ts e2e/comments.spec.ts` | **PASSED** (`exit_code: 0`, `21.8s`) | 6/6 tests passed across `desktop-chromium` and `mobile-chromium` (notifications + comment highlight deep-link, redesigned Facebook PostComposer, and Messenger-style Comments UI) |

### Additional Polish Verified in Scope
- Mobile full-bleed Notifications layout (`mobileFlush` in `app-shell.tsx`), Facebook-style notification sound + persistent mute toggle (`notification-sound.ts`), O(1) `?comment=<id>#comment-<id>` deep-link focus with smooth scroll & temporary blue highlight glow, Messenger chat typing-indicator outer-overflow fix (`chat-thread.tsx`), authentic Facebook mobile/desktop `PostComposer` modal, and Messenger-style fit-width comment bubbles & pill composers.

## 4. Developer Sign-Off
- **Confirmed by Developer:** Yes
- **Date:** 2026-12-03
