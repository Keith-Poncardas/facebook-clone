# Implementation Plan: P5-S3 — Real-Time In-App Notification System

## 1. Technical Approach

### Architectural Overview & Module Boundaries
`P5-S3` completes `PHASE-5` by wiring all 8 social triggers through the unified `apps/web` write path (`ADR-005`), persisting notifications to the existing `notifications` PostgreSQL table (`packages/db/src/schema/notifications.ts`), caching unread badge counts in Redis (`cache:unread:notif:<userId>`, TTL `300s`), and fanning out live `notification:new` events via Redis Pub/Sub (`rt:events:notification`) → `apps/realtime` (`pubsub-bridge.ts`, already bridged in `P5-S1`).

1. **Shared Browser-Safe Contracts (`packages/shared`):**
   - Extend `realtimeNotificationPayloadSchema` in `packages/shared/src/realtime.ts` with **optional, backward-compatible** actor & snippet metadata (`actorName`, `actorUsername`, `actorImage`, `postExcerpt`, `commentExcerpt`) so `apps/realtime` forwards rich payloads to `user:<recipientId>` without breaking existing `P5-S1` tests or forcing extra client HTTP fetches.
   - Add `packages/shared/src/schemas/notification.ts` (`notificationFilterSchema`, `listNotificationsQuerySchema`) re-exported via `packages/shared/src/schemas/index.ts`.

2. **Client-Safe Notification Types & Presentation Helpers (`apps/web/src/lib/notification-types.ts`):**
   - Pure TypeScript DTOs (`NotificationActorDto`, `NotificationItemDto`, `PaginatedNotificationsResponse`, `MarkNotificationReadResponse`, `MarkAllNotificationsReadResponse`), filter parser, `UNREAD_NOTIFICATIONS_EVENT` DOM event constants, `buildNotificationHref`, `formatNotificationActionText`, `buildNotificationExcerpt`, and `realtimePayloadToNotificationDto` (for instant prepending of incoming Socket.IO `notification:new` events).
   - Keeping pure helpers separate from `'use client'` UI modules follows our RSC boundary lesson so Server Components and Client Components can share them cleanly.

3. **Notification Domain Service (`apps/web/src/lib/notifications.ts`):**
   - **Permissive Redis Dependency (`NotificationRedisClientLike`):** `Partial<Pick<BetterAuthRedisClientLike, 'get' | 'set' | 'del'>> & Partial<RedisPublisherLike>` so existing service mocks in `posts.ts`, `comments.ts`, `friendships.ts`, and `follows.ts` remain 100% compatible.
   - **`buildNotificationDedupKey(type, targetId)`:**
     - `POST_LIKE` → `POST_LIKE:${postId.toLowerCase()}`
     - `COMMENT_LIKE` → `COMMENT_LIKE:${commentId.toLowerCase()}`
     - `NEW_FOLLOWER` → `'NEW_FOLLOWER'`
     - `FRIEND_REQUEST` → `'FRIEND_REQUEST'`
     - `POST_COMMENT`, `COMMENT_REPLY`, `POST_SHARE`, `FRIEND_ACCEPT` → `null`
   - **`createNotification(deps, input)`:**
     1. Immediately short-circuits when `actorId.toLowerCase() === recipientId.toLowerCase()` (self-suppression).
     2. Executes `INSERT INTO notifications (...) VALUES (...) ON CONFLICT DO NOTHING RETURNING *`.
     3. If no row was returned (duplicate toggle conflict against `notifications_dedup_uidx`), returns `{ created: false, notification: null }` **without** invalidating Redis or publishing to Pub/Sub.
     4. If a row was inserted: invalidates `cache:unread:notif:<recipientId>`, computes/re-caches the fresh `unreadCount`, hydrates actor (`PUBLIC_USER_COLUMNS`) + optional post/comment excerpt, and publishes `rt:events:notification` best-effort via `publishNotificationEvent`.
   - **`createNotificationSafely(deps, input)`:** Thin wrapper catching and logging any unexpected notification persistence/Redis error so primary social mutations (`likePost`, `createComment`, `sharePost`, `likeComment`, `sendFriendRequest`, `acceptFriendRequest`, `followUser`) never roll back or fail due to transient notification side-effect issues, while still awaiting DB insertion deterministically before HTTP responses return.
   - **`getUnreadNotificationsCount(deps, userId)`:** Read-through Redis cache on `REDIS_KEYS.unreadNotifications(userId)` (`EX 300`). Falls back gracefully to PostgreSQL `SELECT COUNT(*) FROM notifications WHERE recipient_id = :userId AND is_read = false` (backed by `notifications_recipient_unread_idx`) on cache miss or Redis outage.
   - **`listNotifications(deps, viewerId, options)`:** Keyset cursor pagination `(created_at DESC, id DESC)` using PostgreSQL microsecond-precision UTC timestamps (`decodeTimestampCursor` / `encodeTimestampCursor`), supporting `filter: 'all' | 'unread'`. Batch-hydrates distinct actors (`PUBLIC_USER_COLUMNS`), distinct referenced posts (respecting `canViewerSeePost` so private post text is never leaked if visibility tightened after the event), and distinct referenced comments (hiding `deletedAt !== null` text) in parallel with zero N+1 queries.
   - **`markNotificationRead(deps, viewerId, rawNotificationId)`:** Validates UUID (`400`), looks up notification (`404` if missing, `403` if `recipientId !== viewerId`), idempotently sets `is_read = true, read_at = COALESCE(read_at, now())`, invalidates `cache:unread:notif:<viewerId>`, and returns `{ id, isRead: true, readAt, unreadCount }`.
   - **`markAllNotificationsRead(deps, viewerId)`:** Updates `WHERE recipient_id = :viewerId AND is_read = false`, invalidates and refreshes `cache:unread:notif:<viewerId>` to `0`, and returns `{ updatedCount, unreadCount: 0 }`.

4. **Wiring All 8 Social Triggers into Existing Domain Services:**
   - `apps/web/src/lib/posts.ts`:
     - `likePost`: Use `.returning({ postId: postLikes.postId })` on `post_likes` insert; only when a new like row is inserted, call `createNotificationSafely` with `type: 'POST_LIKE'`, `recipientId: postRow.authorId`, `postId: postRow.id`.
     - `sharePost`: Include `authorId: posts.authorId` when selecting `originalRow`; after inserting the share post, call `createNotificationSafely` with `type: 'POST_SHARE'`, `recipientId: resolvedOriginal.authorId`, `postId: resolvedOriginal.id`.
   - `apps/web/src/lib/comments.ts`:
     - `createComment`: Capture `targetCommentAuthorId` when replying (`parentTargetId !== null`). After inserting `created`:
       - If top-level (`parentTargetId === null`): call `createNotificationSafely` with `type: 'POST_COMMENT'`, `recipientId: post.authorId`, `postId: post.id`, `commentId: created.id`.
       - If reply (`parentTargetId !== null` and `targetCommentAuthorId` is non-null): call `createNotificationSafely` with `type: 'COMMENT_REPLY'`, `recipientId: targetCommentAuthorId`, `postId: post.id`, `commentId: created.id`.
     - `likeComment`: Use `.returning({ commentId: commentLikes.commentId })` on `comment_likes` insert; when newly inserted and `loaded.comment.authorId` is non-null, call `createNotificationSafely` with `type: 'COMMENT_LIKE'`, `recipientId: loaded.comment.authorId`, `postId: loaded.post.id`, `commentId: loaded.comment.id`.
   - `apps/web/src/lib/friendships.ts`:
     - `sendFriendRequest`: When `outcome.action === 'REQUEST_SENT'`, call `createNotificationSafely` with `type: 'FRIEND_REQUEST'`, `recipientId: targetUserId`. When `outcome.action === 'AUTO_ACCEPTED'`, call `createNotificationSafely` with `type: 'FRIEND_ACCEPT'`, `recipientId: targetUserId`.
     - `acceptFriendRequest`: After transaction commits, call `createNotificationSafely` with `type: 'FRIEND_ACCEPT'`, `recipientId: requesterUserId`.
   - `apps/web/src/lib/follows.ts`:
     - `followUser`: When `created === true`, call `createNotificationSafely` with `type: 'NEW_FOLLOWER'`, `recipientId: targetUserId`.
   - `apps/web/src/lib/messaging.ts`: No changes — explicitly verified in tests that messaging produces zero rows in `notifications`.

5. **Notifications HTTP Route Handlers (`apps/web`):**
   - Centralize testable handler factories in `apps/web/src/lib/notification-route-handlers.ts` (matching `messaging-route-handlers.ts`, `post-route-handlers.ts`, `comment-route-handlers.ts`, `social-route-handlers.ts`) with `Cache-Control: no-store`, `requireApiSession(request.headers)`, `assertSameOrigin(request)` on mutations, Zod validation, and `handleApiError`.
   - Thin App Router files under `apps/web/src/app/api/notifications/**` exporting `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`.

6. **Responsive Real-Time UI & `AppShell` Synchronization (`apps/web`):**
   - `apps/web/src/app/notifications/page.tsx`: Authenticated SSR page (`noindex, nofollow`, `dynamic = 'force-dynamic'`), loading initial notifications, `unreadNotificationsCount`, and `unreadMessagesCount` in parallel.
   - `apps/web/src/components/notifications/notifications-view.tsx`: Responsive Light/Dark UI built with existing `shadcn/ui` primitives (`Button`, `Avatar`, `Card`, `Skeleton`) and `lucide-react` icons:
     - `All` / `Unread` filter tabs + `Mark all as read` action.
     - Unread highlight (`bg-primary/5`) + primary indicator dot + explicit `"Mark as read"` button (`min-h-11 sm:min-h-8` touch-friendly on mobile) + click-to-read (`keepalive: true`) deep-link navigation.
     - Live `useRealtime().onNotificationNew` subscription prepending deduplicated incoming notifications and dispatching `UNREAD_NOTIFICATIONS_EVENT`.
     - Cursor-paginated `"Load more"` button, empty states, and retryable error state.
   - `apps/web/src/components/layout/app-shell.tsx`:
     - Subscribe to `useRealtime().onNotificationNew` and `UNREAD_NOTIFICATIONS_EVENT` in `AppShellInner` (mirroring `liveUnreadMessagesCount`) so desktop top navbar (`desktop-badge-notifications`), left sidebar, mobile bottom nav (`mobile-badge-notifications`), and mobile drawer badges stay live in sync across all pages.
   - `apps/web/src/components/layout/nav-items.ts`: Flip `notifications` `prefetch: true`.
   - `apps/web/src/components/comments/comment-item.tsx`: Add `id={`comment-${comment.id}`}` and `scroll-mt-20` on the comment wrapper so `#comment-<id>` deep-links land cleanly below the sticky navbar.
   - Pass SSR `unreadNotificationsCount` (using `getUnreadNotificationsCount({ db, redis: getOptionalRedis() }, userId)`) into `<AppShell>` across all 7 existing authenticated pages (`feed`, `friends`, `messages`, `search`, `settings`, `u/[username]`, `posts/[id]`).

---

## 2. Planned File Changes

### Create
- `packages/shared/src/schemas/notification.ts` — Zod schemas (`notificationFilterSchema`, `listNotificationsQuerySchema`) for notification query validation.
- `apps/web/src/lib/notification-types.ts` — Client-safe DTOs, `UNREAD_NOTIFICATIONS_EVENT` contract, deep-link `href` resolver, action copy formatter, excerpt truncation, and realtime-to-DTO mapper.
- `apps/web/src/lib/notifications.ts` — Notification domain service (`createNotification`, `createNotificationSafely`, `buildNotificationDedupKey`, `getUnreadNotificationsCount`, `invalidateUnreadNotificationsCache`, `listNotifications`, `markNotificationRead`, `markAllNotificationsRead`).
- `apps/web/src/lib/notification-route-handlers.ts` — Dependency-injected Next.js route handler factories for all 4 notification endpoints.
- `apps/web/src/app/api/notifications/route.ts` — `GET /api/notifications`.
- `apps/web/src/app/api/notifications/unread-count/route.ts` — `GET /api/notifications/unread-count`.
- `apps/web/src/app/api/notifications/[id]/read/route.ts` — `PATCH /api/notifications/[id]/read`.
- `apps/web/src/app/api/notifications/read-all/route.ts` — `POST /api/notifications/read-all`.
- `apps/web/src/components/notifications/notifications-view.tsx` — Responsive real-time Notifications feed UI (`All`/`Unread` tabs, live Socket.IO prepending, mark one/all read, cursor pagination, deep-links).
- `apps/web/src/app/notifications/page.tsx` — Authenticated `/notifications` SSR page (`noindex, nofollow`).
- `apps/web/src/lib/__tests__/notifications.test.ts` — Unit tests for `dedup_key`, deep-link resolution, copy formatting, Redis read-through cache hit/miss/invalidation/fallback, and notification route handlers (auth, CSRF, Zod, ownership `403`/`404`).
- `apps/web/src/components/notifications/__tests__/notifications-view.test.tsx` — React Testing Library component tests for `NotificationsView` (filter tabs, unread highlight, live `notification:new` prepend, single & bulk mark-read, `UNREAD_NOTIFICATIONS_EVENT` sync, load-more, empty/error states).
- `apps/web/src/__tests__/notifications.integration.test.ts` — Live PostgreSQL + Redis integration tests covering all 8 social triggers, self-suppression, toggle-spam deduplication, reciprocal auto-accept, chat exclusion, cursor pagination, cross-user `403`, Redis `cache:unread:notif:<userId>` lifecycle, and `rt:events:notification` Pub/Sub payloads.
- `apps/web/e2e/notifications.spec.ts` — Multi-browser Playwright E2E test (desktop + mobile) verifying real-time live notification delivery, badge increment without refresh, deep-link navigation, single mark-read, and mark-all-read.

### Modify
- `packages/shared/src/realtime.ts` — Add optional backward-compatible actor & excerpt metadata fields to `realtimeNotificationPayloadSchema`.
- `packages/shared/src/schemas/index.ts` — Re-export `./notification.js`.
- `apps/web/src/lib/posts.ts` — Wire `POST_LIKE` in `likePost` and `POST_SHARE` in `sharePost` (selecting `resolvedOriginal.authorId`).
- `apps/web/src/lib/comments.ts` — Wire `POST_COMMENT` and `COMMENT_REPLY` in `createComment`, and `COMMENT_LIKE` in `likeComment`.
- `apps/web/src/lib/friendships.ts` — Wire `FRIEND_REQUEST` and reciprocal `FRIEND_ACCEPT` in `sendFriendRequest`, and `FRIEND_ACCEPT` in `acceptFriendRequest`.
- `apps/web/src/lib/follows.ts` — Wire `NEW_FOLLOWER` in `followUser`.
- `apps/web/src/components/layout/nav-items.ts` — Set `prefetch: true` on `notifications`.
- `apps/web/src/components/layout/app-shell.tsx` — Subscribe to `onNotificationNew` and `UNREAD_NOTIFICATIONS_EVENT` for live unread notification badge synchronization across desktop and mobile navigation.
- `apps/web/src/components/comments/comment-item.tsx` — Add `id={`comment-${comment.id}`}` and `scroll-mt-20` for `#comment-<id>` deep-link anchoring.
- `apps/web/src/app/feed/page.tsx`, `apps/web/src/app/friends/page.tsx`, `apps/web/src/app/messages/page.tsx`, `apps/web/src/app/search/page.tsx`, `apps/web/src/app/settings/page.tsx`, `apps/web/src/app/u/[username]/page.tsx`, `apps/web/src/app/posts/[id]/page.tsx` — Pass SSR `unreadNotificationsCount` into `<AppShell>`.
- `apps/web/src/components/layout/__tests__/app-shell.test.tsx` (if present — extend to verify live `onNotificationNew` and `UNREAD_NOTIFICATIONS_EVENT` badge updates).

---

## 3. Data & Migration Plan
**None.** All required PostgreSQL schema objects already exist from `P1-S2` (`packages/db/src/schema/notifications.ts`):
- Table `notifications` + enum `notification_type_enum` (all 8 types)
- `notifications_no_self_check` (`recipient_id <> actor_id`)
- `notifications_dedup_uidx` (`UNIQUE (recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`)
- `notifications_recipient_created_id_idx` (`(recipient_id, created_at DESC, id DESC)`)
- `notifications_recipient_unread_idx` (`(recipient_id) WHERE is_read = false`)
- Redis keyspace `REDIS_KEYS.unreadNotifications(userId)` (`cache:unread:notif:<userId>`, TTL `300s`) and channel `REDIS_CHANNELS.NOTIFICATION` (`rt:events:notification`) already exist in `packages/shared/src/redis-keys.ts`, and `apps/realtime/src/pubsub-bridge.ts` already forwards `rt:events:notification` → `notification:new` on `user:<recipientId>`.

---

## 4. Verification & Test Strategy

| Acceptance Criterion | Automated Test Coverage |
|---|---|
| **AC-1 (All 8 Social Triggers Persist & Push Live)** | `notifications.integration.test.ts` triggers each of the 8 social mutations (`likePost`, `createComment` L1, `createComment` L2/L3 reply, `likeComment`, `sharePost`, `sendFriendRequest`, `acceptFriendRequest` + reciprocal `AUTO_ACCEPTED`, `followUser`), asserts exact DB rows (`recipient_id`, `actor_id`, `type`, `post_id`, `comment_id`) and live `rt:events:notification` Redis Pub/Sub payloads; `e2e/notifications.spec.ts` verifies live browser delivery without page refresh. |
| **AC-2 (Self-Suppression & Chat Separation)** | `notifications.integration.test.ts` executes self-like, self-comment, self-reply, self-comment-like, self-share, and `sendConversationMessage` (DM & group), asserting zero `notifications` rows created and zero `rt:events:notification` publishes. |
| **AC-3 (Toggle-Spam Deduplication)** | `notifications.integration.test.ts` performs Like→Unlike→Like, CommentLike→Unlike→Like, Follow→Unfollow→Follow, and FriendRequest Send→Cancel→Send cycles, asserting exactly 1 DB row per cycle, 1 Pub/Sub publish, and zero unhandled constraint errors. |
| **AC-4 (Redis Unread Cache & Invalidation)** | `notifications.test.ts` unit-tests Redis cache hit (zero DB query), cache miss (DB query + `SET EX 300`), invalidation on insert/mark-one/mark-all, and Redis error fallback; `notifications.integration.test.ts` verifies live Redis key `cache:unread:notif:<userId>` population, TTL, and invalidation. |
| **AC-5 (Cursor-Paginated API & Zero N+1)** | `notifications.integration.test.ts` paginates across multiple cursor pages (`filter=all` and `filter=unread`) asserting zero duplicates/skips, `PUBLIC_USER_COLUMNS` projection (no `email`), private/deleted excerpt redaction, and `Cache-Control: no-store`. |
| **AC-6 (Read Mutations, Auth & CSRF)** | `notifications.test.ts` tests `401` unauthenticated, `403` cross-origin CSRF, `400` invalid UUID/query, `404` missing notification, `403` cross-user ownership denial, and idempotent `PATCH /read` + `POST /read-all`; `notifications.integration.test.ts` verifies DB state & Redis cache sync. |
| **AC-7 (Real-Time UI, Deep-Links & AppShell Badges)** | `notifications-view.test.tsx` verifies `All`/`Unread` tabs, live `onNotificationNew` prepending, single/all mark-as-read, `UNREAD_NOTIFICATIONS_EVENT`, deep-links, and empty/error states; `app-shell.test.tsx` verifies live notification badge sync; `e2e/notifications.spec.ts` verifies desktop & mobile layouts, live badge increment, deep-link navigation, and read sync without horizontal overflow. |
| **AC-8 (Full Verification Gate)** | Run `pnpm --filter @repo/web test:integration -- src/__tests__/notifications.integration.test.ts`, `pnpm --filter @repo/web test:e2e -- e2e/notifications.spec.ts`, and `atool verify P5-S3 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`). |
