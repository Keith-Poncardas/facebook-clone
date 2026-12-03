---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-03T01:38:31Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P5-S3 — Real-Time In-App Notification System

## 1. Traceability
- **Roadmap Phase:** `PHASE-5` (*Real-Time Infrastructure, Messaging & Notifications*)
- **Specification ID:** `P5-S3` (`realtime-notifications`)
- **Depends On:** `P5-S1` (`IMPLEMENTED`), `P3-S3` (`IMPLEMENTED`), `P4-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 2 & Section 5 (Unified write path in `apps/web` + Redis Pub/Sub fan-out to `apps/realtime`)
  - `docs/context/project-context.md` Section 3 (Authenticated users receive notifications; unauthenticated visitors/crawlers must never access notifications)
  - `docs/context/project-context.md` Section 4.8 (Full 8-event social notification trigger set, self-suppression, strict chat-message exclusion, toggle-spam deduplication, PostgreSQL persistence, real-time Redis Pub/Sub → `apps/realtime` push, unread badge, read/unread state tracking, mark-as-read, mark-all-as-read)
  - `docs/context/project-context.md` Section 4.11 & Section 4.12 (Responsive mobile & desktop Light/Dark UI; `noindex, nofollow` on `/notifications`)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (Strict auth/ownership checks, CSRF/origin validation, Zod validation, cursor pagination, zero N+1 queries, Redis caching for unread badge counts, sanitized errors)
  - `docs/database/architecture.md` Section 2.6 (`notifications` table & `notification_type_enum`), Section 2.7 (`rt:events:notification` Pub/Sub channel & `cache:unread:notif:<userId>` TTL `300s`), Section 4.1 (`notifications_no_self_check` & partial unique `notifications_dedup_uidx`), Section 5.1 (Notification indexes), Section 6 #5 (Toggle-spam deduplication rationale)
  - `.agentic/memory/decisions.md` `ADR-001`, `ADR-005`, `ADR-007`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P5-S3`)

## 2. Objective & Scope

### Objective
Implement the complete persisted and real-time **8-event in-app social notification system** following the unified `apps/web` write path (`ADR-005`). Every qualifying social mutation (`POST_LIKE`, `POST_COMMENT`, `COMMENT_REPLY`, `COMMENT_LIKE`, `POST_SHARE`, `FRIEND_REQUEST`, `FRIEND_ACCEPT`, `NEW_FOLLOWER`) persists a notification in PostgreSQL (with strict self-suppression and database-enforced toggle-spam deduplication), invalidates and updates the Redis unread badge cache (`cache:unread:notif:<userId>`), and pushes live `notification:new` events via Redis Pub/Sub (`rt:events:notification`) → `apps/realtime` to online recipients' browsers without page refresh. Authenticated users can browse cursor-paginated notifications (`All` / `Unread`), navigate directly to target content via deep-links, mark individual notifications as read, and mark all notifications as read with immediate badge synchronization across desktop and mobile navigation.

### In Scope
- **Shared Realtime Notification Payload Enrichment (`packages/shared`):**
  - Backward-compatible optional actor & target-snippet metadata on `realtimeNotificationPayloadSchema` (`actorName`, `actorUsername`, `actorImage`, `postExcerpt`, `commentExcerpt`) so `apps/realtime` forwards rich live items on `notification:new` without extra HTTP roundtrips or breaking existing `P5-S1` contracts.
- **Notification Domain Service (`apps/web/src/lib/notifications.ts`, `apps/web/src/lib/notification-types.ts`):**
  - `createNotification`: Enforces self-suppression (`actorId !== recipientId`), deterministic `dedup_key` generation for toggleable types (`POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, `FRIEND_REQUEST`), `ON CONFLICT DO NOTHING` deduplication, post-insert Redis unread count cache invalidation (`cache:unread:notif:<recipientId>`), and best-effort `rt:events:notification` publication via `publishNotificationEvent` with updated `unreadCount` and actor metadata.
  - `getUnreadNotificationsCount`: Read-through Redis cache (`cache:unread:notif:<userId>`, TTL `300s`) backed by indexed PostgreSQL `COUNT(*)` (`notifications_recipient_unread_idx`) with graceful fallback when Redis is unavailable.
  - `listNotifications`: Keyset cursor-paginated (`(created_at DESC, id DESC)`) feed supporting `filter: 'all' | 'unread'`, batched `PUBLIC_USER_COLUMNS` actor hydration and post/comment excerpt hydration (zero N+1 queries), and accurate `unreadCount`.
  - `markNotificationRead`: Owner-verified single-item read mutation (`is_read = true`, `read_at = now()`), idempotent on already-read items, invalidating Redis unread cache and returning updated `unreadCount`.
  - `markAllNotificationsRead`: Bulk read mutation for the authenticated recipient (`WHERE recipient_id = :viewer AND is_read = false`), invalidating Redis unread cache and returning `{ updatedCount, unreadCount: 0 }`.
- **Wiring All 8 Social Triggers into Existing Mutation Services (`apps/web`):**
  - `apps/web/src/lib/posts.ts`: `likePost` → `POST_LIKE`; `sharePost` → `POST_SHARE`.
  - `apps/web/src/lib/comments.ts`: `createComment` → `POST_COMMENT` (top-level) and `COMMENT_REPLY` (nested reply); `likeComment` → `COMMENT_LIKE`.
  - `apps/web/src/lib/friendships.ts`: `sendFriendRequest` → `FRIEND_REQUEST` (on `REQUEST_SENT`) and `FRIEND_ACCEPT` (on reciprocal `AUTO_ACCEPTED`); `acceptFriendRequest` → `FRIEND_ACCEPT`.
  - `apps/web/src/lib/follows.ts`: `followUser` → `NEW_FOLLOWER`.
  - Verify `apps/web/src/lib/messaging.ts` continues to NEVER generate bell notifications.
- **Notifications API Endpoints (`apps/web/src/app/api/notifications/**`):**
  - `GET /api/notifications` (cursor-paginated list + `filter=all|unread` + `unreadCount`)
  - `GET /api/notifications/unread-count` (Redis-cached unread badge count)
  - `PATCH /api/notifications/[id]/read` (CSRF-protected, owner-only mark single read)
  - `POST /api/notifications/read-all` (CSRF-protected mark all read)
- **Real-Time Notifications UI & `AppShell` Integration (`apps/web`):**
  - Dedicated authenticated `/notifications` page (`robots: noindex, nofollow`, `dynamic = 'force-dynamic'`), enabling `prefetch: true` on `notifications` in `apps/web/src/components/layout/nav-items.ts`.
  - Responsive `NotificationsView` component (`All` / `Unread` tabs, `Mark all as read`, unread visual highlight + unread dot, click-to-mark-read + deep-link navigation, explicit per-item `"Mark as read"` button, cursor-paginated `"Load more"`, live `onNotificationNew` prepending without page refresh, accessible empty/loading/error states, Light & Dark theme parity).
  - Live `AppShell` unread notification badge synchronization: SSR initial `unreadNotificationsCount` passed from all authenticated `AppShell` pages (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/u/[username]`, `/posts/[id]`) + client-side `useRealtime().onNotificationNew` live increments and cross-component DOM sync (`UNREAD_NOTIFICATIONS_EVENT`) across desktop navbar, left sidebar, mobile bottom nav, and mobile drawer.
  - Comment anchor IDs (`id="comment-<commentId>"`) in `apps/web/src/components/comments/comment-item.tsx` so `POST_COMMENT`, `COMMENT_REPLY`, and `COMMENT_LIKE` deep-links land cleanly on the target comment.
- **Automated Testing:**
  - Unit tests (`apps/web`) covering `dedup_key` builders, deep-link resolution, copy formatting, cursor encoding/decoding, Redis cache hit/miss/invalidation logic, route handler validation/CSRF/auth, and `NotificationsView` + `AppShell` live badge UI behavior (Testing Library).
  - Live PostgreSQL + Redis integration tests (`apps/web`) verifying all 8 social triggers end-to-end, self-suppression, toggle-spam deduplication (Like/Unlike/Like, Comment Like/Unlike/Like, Follow/Unfollow/Follow, Friend Request Send/Cancel/Send), reciprocal friend-request `FRIEND_ACCEPT` trigger, strict chat-message exclusion, cursor pagination without duplicates/skips, cross-user mark-read `403` isolation, Redis `cache:unread:notif:<userId>` caching/invalidation, and `rt:events:notification` Pub/Sub payload publication.
  - Multi-browser Playwright E2E test verifying real-time live notification delivery without page refresh (badge increment + live item appearance on `/notifications`), deep-link navigation, single mark-as-read, and mark-all-as-read across desktop and mobile viewports.

### Out of Scope
- Email notifications, Web Push / browser push notifications, SMS, or digest emails (in-app real-time notifications only in v1).
- Per-event-type notification preference toggles or mute/snooze settings (not in v1 scope).
- Notification deletion/dismissal or notification aggregation/grouping (e.g., `"Alice and 3 others liked your post"`)—each persisted row renders individually in reverse-chronological order.
- Bell notifications for direct or group chat messages (explicitly excluded; messaging uses its dedicated Messaging unread badge).
- Database schema migrations (the `notifications` table, `notification_type_enum`, `notifications_no_self_check`, `notifications_dedup_uidx`, and both read/unread indexes already exist from `P1-S2`).

---

## 3. Functional Requirements

### 3.1 Full 8-Event Social Trigger Matrix
Every qualifying social action executes inside `apps/web` and triggers `createNotification` **after** the primary PostgreSQL mutation succeeds:

| # | `NotificationType` | Source Service & Function | Trigger Condition | `recipientId` | `postId` | `commentId` | `dedupKey` |
|---|---|---|---|---|---|---|---|
| 1 | `POST_LIKE` | `posts.ts` → `likePost` | New `post_likes` row inserted | `post.authorId` | `post.id` | `null` | `POST_LIKE:<postId>` |
| 2 | `POST_COMMENT` | `comments.ts` → `createComment` | Top-level comment (`depth === 1`, `parentTargetId === null`) inserted | `post.authorId` | `post.id` | `created.id` | `null` |
| 3 | `COMMENT_REPLY` | `comments.ts` → `createComment` | Nested reply (`parentTargetId !== null`, `depth` 2 or 3) inserted | `targetComment.authorId` (skip if `null`) | `post.id` | `created.id` | `null` |
| 4 | `COMMENT_LIKE` | `comments.ts` → `likeComment` | New `comment_likes` row inserted | `comment.authorId` (skip if `null`) | `post.id` | `comment.id` | `COMMENT_LIKE:<commentId>` |
| 5 | `POST_SHARE` | `posts.ts` → `sharePost` | Share post inserted (`is_share = true`) | `resolvedOriginal.authorId` | `resolvedOriginal.id` | `null` | `null` |
| 6 | `FRIEND_REQUEST` | `friendships.ts` → `sendFriendRequest` | `outcome.action === 'REQUEST_SENT'` | `targetUserId` | `null` | `null` | `FRIEND_REQUEST` |
| 7 | `FRIEND_ACCEPT` | `friendships.ts` → `acceptFriendRequest` **and** `sendFriendRequest` (`AUTO_ACCEPTED`) | Pending request accepted (explicitly or via atomic reciprocal auto-accept) | `requesterUserId` (or `targetUserId` on auto-accept) | `null` | `null` | `null` |
| 8 | `NEW_FOLLOWER` | `follows.ts` → `followUser` | New `follows` row inserted (`created === true`) | `targetUserId` | `null` | `null` | `NEW_FOLLOWER` |

**Trigger Rules & Invariants:**
1. **Self-Suppression:** If `actorId.toLowerCase() === recipientId.toLowerCase()`, `createNotification` MUST immediately return `{ created: false, notification: null }` without touching PostgreSQL, Redis, or Pub/Sub.
2. **Level-3 Flattened Replies:** When User C replies to User B's Level-3 comment (which attaches under User A's Level-2 parent per `P4-S1`), `COMMENT_REPLY` notifies `targetComment.authorId` (User B, the comment being replied to) unless User B is User C or anonymized (`authorId === null`).
3. **1-Level Share Attribution:** `POST_SHARE` resolves to `resolvedOriginal.authorId` and sets `postId = resolvedOriginal.id` (which is guaranteed `PUBLIC` and always accessible to the original author, never leaking a sharer's private `ONLY_ME`/`FRIENDS` wrapper post).
4. **No Chat Bell Notifications:** `sendConversationMessage` and all group chat operations MUST NEVER write to `notifications` or publish `rt:events:notification`.
5. **Toggle-Spam Deduplication:**
   - For the 4 toggleable types (`POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, `FRIEND_REQUEST`), `dedup_key` is populated deterministically (with lowercase UUIDs where applicable) and inserted via `INSERT ... ON CONFLICT DO NOTHING RETURNING *` against `notifications_dedup_uidx (recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`.
   - When a conflict occurs (e.g., User A likes a post, unlikes it, and likes it again; or follows, unfollows, and follows again; or sends, cancels, and re-sends a friend request), PostgreSQL suppresses the duplicate row, `createNotification` returns `{ created: false, notification: null }`, Redis unread cache is NOT invalidated, and **NO** `rt:events:notification` event is published.
   - Non-toggleable types (`POST_COMMENT`, `COMMENT_REPLY`, `POST_SHARE`, `FRIEND_ACCEPT`) store `dedup_key = NULL` so distinct comments, replies, shares, or future re-accepted friendships each create their own notification.
6. **Non-Breaking Resilience:** Notification persistence executes after the primary social mutation commits so immediate subsequent reads deterministically see the notification. If notification insertion or Redis/PubSub encounters a transient error, it is logged via structured logging without rolling back or failing the primary social mutation (like, comment, share, follow, or friendship).

### 3.2 Redis Unread Count Cache & Live Pub/Sub Fan-Out
1. **Read-Through Cache (`cache:unread:notif:<userId>`, TTL `300s`):**
   - `getUnreadNotificationsCount` checks Redis key `REDIS_KEYS.unreadNotifications(userId)` (`cache:unread:notif:<userId>`).
   - On a valid non-negative integer cache hit, it returns that value without querying PostgreSQL.
   - On a cache miss (or if Redis is unavailable/errors), it queries PostgreSQL `SELECT COUNT(*) FROM notifications WHERE recipient_id = :userId AND is_read = false` and best-effort caches the result with `EX 300` (`REDIS_TTLS.UNREAD_NOTIF_SECONDS`).
2. **Cache Invalidation:**
   - `DEL cache:unread:notif:<userId>` runs immediately after:
     1. A new notification is inserted for `recipientId` (non-duplicate).
     2. A single unread notification is marked read (`markNotificationRead`).
     3. All unread notifications are marked read (`markAllNotificationsRead`).
     4. Account deletion (`account-deletion.ts`, already implemented in `P2-S4`).
3. **Real-Time Live Push (`rt:events:notification` → `notification:new`):**
   - Whenever `createNotification` inserts a new row, it computes the recipient's current `unreadCount` (re-populating the Redis cache) and publishes a validated `RealtimeNotificationEvent` to `REDIS_CHANNELS.NOTIFICATION` (`rt:events:notification`) via `publishNotificationEvent`.
   - `apps/realtime` (`pubsub-bridge.ts`, implemented in `P5-S1`) automatically fans out `SOCKET_EVENTS.NOTIFICATION_NEW` (`notification:new`) to room `user:<recipientId>`.

### 3.3 Read State Management & Deep-Links
1. **Single Mark as Read:** Marking a notification read sets `is_read = true` and `read_at = now()` (preserving original `read_at` if already read so the endpoint is idempotent), invalidates `cache:unread:notif:<viewerId>`, and returns the updated notification state + exact `unreadCount`.
2. **Mark All as Read:** Updates all rows `WHERE recipient_id = :viewerId AND is_read = false` with `is_read = true, read_at = now()`, invalidates `cache:unread:notif:<viewerId>` (or sets `0` with `EX 300`), and returns `{ updatedCount, unreadCount: 0 }`.
3. **Deep-Link Targets:** Each notification item exposes a deterministic client `href`:
   - `POST_LIKE`, `POST_SHARE` → `/posts/<postId>` (fallback `/u/<actor.username>` if `postId` is null)
   - `POST_COMMENT`, `COMMENT_REPLY`, `COMMENT_LIKE` → `/posts/<postId>#comment-<commentId>` (or `/posts/<postId>` if `commentId` is null)
   - `FRIEND_REQUEST` → `/friends?tab=incoming`
   - `FRIEND_ACCEPT`, `NEW_FOLLOWER` → `/u/<actor.username>`

### 3.4 Responsive UI, Real-Time UX & Accessibility
1. **`/notifications` Page (`apps/web/src/app/notifications/page.tsx`):**
   - Server-guarded via `requirePageSession('/notifications')` (unauthenticated visitors redirect to `/auth/sign-in?callbackUrl=%2Fnotifications`).
   - Emits `metadata.robots = { index: false, follow: false }` and `export const dynamic = 'force-dynamic'`.
   - Renders inside `AppShell` with SSR initial notifications (`limit = 20`), `nextCursor`, `unreadNotificationsCount`, and `unreadMessagesCount`.
   - Flips `prefetch: true` on the `notifications` item in `apps/web/src/components/layout/nav-items.ts`.
2. **`NotificationsView` Component:**
   - **Header Controls:** Page title (`Notifications`), `All` and `Unread` filter tabs (showing live unread count pill when `> 0`), and a `Mark all as read` button (disabled when `unreadCount === 0` or pending).
   - **Notification Row Card:**
     - Actor avatar (`Avatar` + initials fallback) with a subtle type badge icon (Heart for likes, MessageSquare for comments/replies, Repeat2 for shares, UserPlus/UserCheck for friendships, Rss/UserPlus for followers).
     - Human-readable action copy (e.g., `"Alice liked your post"`, `"Alice commented on your post"`, `"Alice replied to your comment"`, `"Alice liked your comment"`, `"Alice shared your post"`, `"Alice sent you a friend request"`, `"Alice accepted your friend request"`, `"Alice started following you"`), optional truncated post/comment excerpt (safely escaped by React, zero `dangerouslySetInnerHTML`), and relative timestamp.
     - Clear unread indicator: subtle tinted surface (`bg-primary/5`) + unread primary dot + accessible `"Unread"` indicator, distinct in both Light and Dark modes.
     - Clicking an unread notification row triggers optimistic + API `PATCH /api/notifications/[id]/read` (using `keepalive: true` so navigation never drops the request) and navigates to its deep-link `href`.
     - Explicit secondary action button (`Mark as read`) on unread items so users can mark items read without navigating away (touch target `>= 44px` on mobile).
   - **Live Real-Time Updates:** Subscribes to `useRealtime().onNotificationNew`. Incoming events are deduplicated by `notification.id`, prepended to the top of the list in real time without page refresh, and broadcast via `UNREAD_NOTIFICATIONS_EVENT` to keep `AppShell` badges synchronized.
   - **Pagination & States:** Cursor-based `"Load more"` button when `nextCursor !== null`, skeleton loading state when switching tabs, empty states for both `All` and `Unread` tabs, and non-intrusive inline error banner with retry on transient failures.
3. **Live `AppShell` Unread Notifications Badge Synchronization:**
   - All authenticated `AppShell` pages pass SSR `unreadNotificationsCount` (computed via `getUnreadNotificationsCount`).
   - `AppShellInner` subscribes to `useRealtime().onNotificationNew` (updating the live badge to `event.unreadCount` when provided, or incrementing by `+1` otherwise) and listens for `UNREAD_NOTIFICATIONS_EVENT` dispatched by `NotificationsView` when single or all notifications are marked read.
   - Badge renders consistently across desktop top navbar (`desktop-badge-notifications`), desktop left sidebar, mobile bottom nav (`mobile-badge-notifications`), and mobile slide-out drawer (capped at `99+` via `formatBadgeCount`).

---

## 4. Data & Interface Contracts

### 4.1 Database Schema (`packages/db`)
No new tables or migrations are required. This spec uses the existing `notifications` table from `packages/db/src/schema/notifications.ts` (`docs/database/architecture.md` §2.6):
- Columns: `id` (UUIDv7 PK), `recipient_id` (FK → `users.id` CASCADE), `actor_id` (FK → `users.id` CASCADE), `type` (`notification_type_enum`), `post_id` (nullable FK → `posts.id` CASCADE), `comment_id` (nullable FK → `comments.id` CASCADE), `dedup_key` (`varchar(160)` nullable), `is_read` (`boolean` default `false`), `read_at` (`timestamptz` nullable), `created_at` (`timestamptz` default `now()`).
- Enforced Constraints & Indexes:
  - `notifications_no_self_check`: `CHECK (recipient_id <> actor_id)`
  - `notifications_dedup_uidx`: `UNIQUE (recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`
  - `notifications_recipient_created_id_idx`: `(recipient_id, created_at DESC, id DESC)`
  - `notifications_recipient_unread_idx`: `(recipient_id) WHERE is_read = false`

### 4.2 Shared Realtime Contract (`packages/shared/src/realtime.ts`)
Extend `realtimeNotificationPayloadSchema` with optional, backward-compatible enrichment fields:

```ts
export const realtimeNotificationPayloadSchema = z.object({
  id: uuidStr,
  recipientId: uuidStr,
  actorId: uuidStr,
  actorName: z.string().max(LIMITS.DISPLAY_NAME_MAX_LENGTH).optional(),
  actorUsername: z.string().max(LIMITS.USERNAME_MAX_LENGTH).optional(),
  actorImage: z.string().nullable().optional(),
  type: z.enum(NOTIFICATION_TYPES),
  postId: uuidStr.nullable(),
  commentId: uuidStr.nullable(),
  postExcerpt: z.string().max(160).nullable().optional(),
  commentExcerpt: z.string().max(160).nullable().optional(),
  isRead: z.boolean(),
  createdAt: isoDateTimeStr,
});
```

`realtimeNotificationEventSchema` remains `{ recipientId, notification, unreadCount? }`, published on `REDIS_CHANNELS.NOTIFICATION` (`rt:events:notification`) and emitted by `apps/realtime` as `SOCKET_EVENTS.NOTIFICATION_NEW` (`notification:new`) to `user:<recipientId>`.

### 4.3 HTTP API Endpoints (`apps/web`)
All endpoints return `Cache-Control: no-store`, require an authenticated Better Auth session (`401 Unauthorized` when missing), and format errors through `handleApiError` (sanitized JSON, zero stack traces or SQL leaks). All state-changing endpoints (`PATCH`, `POST`) enforce same-origin CSRF validation (`assertSameOrigin`).

1. **`GET /api/notifications`**
   - **Query Parameters (Zod-validated):**
     - `cursor?: string` — opaque base64url keyset cursor encoding `{ timestamp, id }` (invalid cursor → `400 Bad Request`)
     - `limit?: number` — integer `1..50`, default `20`
     - `filter?: 'all' | 'unread'` — default `'all'`
   - **Response (`200 OK`):**
     ```json
     {
       "items": [
         {
           "id": "uuid",
           "type": "POST_LIKE",
           "actor": {
             "id": "uuid",
             "name": "Alice Doe",
             "username": "alicedoe",
             "image": "https://..."
           },
           "postId": "uuid | null",
           "commentId": "uuid | null",
           "postExcerpt": "First 120 chars... | null",
           "commentExcerpt": "First 120 chars... | null",
           "href": "/posts/uuid",
           "isRead": false,
           "readAt": null,
           "createdAt": "2026-12-03T01:35:00.000Z"
         }
       ],
       "nextCursor": "string | null",
       "unreadCount": 3
     }
     ```
2. **`GET /api/notifications/unread-count`**
   - **Response (`200 OK`):** `{ "unreadCount": 3 }`
3. **`PATCH /api/notifications/[id]/read`**
   - **Path Param:** `id` (UUID; invalid UUID → `400 Bad Request`)
   - **Authorization:** Notification must exist (`404 Not Found`) and have `recipientId === session.user.id` (`403 Forbidden` if owned by another user).
   - **Response (`200 OK`):**
     ```json
     {
       "id": "uuid",
       "isRead": true,
       "readAt": "2026-12-03T01:36:00.000Z",
       "unreadCount": 2
     }
     ```
4. **`POST /api/notifications/read-all`**
   - **Response (`200 OK`):**
     ```json
     {
       "updatedCount": 2,
       "unreadCount": 0
     }
     ```

### 4.4 Client Event Contract (`apps/web`)
- `UNREAD_NOTIFICATIONS_EVENT = 'socialbook:unread-notifications-updated'` with `CustomEvent<{ count: number }>` dispatched by `NotificationsView` (mirroring `UNREAD_MESSAGES_EVENT` from `P5-S2`) so `AppShell` badges stay exactly in sync across single-read, read-all, and live socket events.

---

## 5. Edge Cases, Error Handling & Security

- **Authentication & Privacy Isolation:**
  - Unauthenticated requests to `/api/notifications*` return `401 Unauthorized`; unauthenticated visits to `/notifications` redirect to `/auth/sign-in`.
  - `GET /api/notifications` strictly filters `WHERE recipient_id = session.user.id` and projects actor profiles exclusively via `PUBLIC_USER_COLUMNS` (never returning `email`, auth provider data, or private fields).
  - `PATCH /api/notifications/[id]/read` rejects cross-user access with `403 Forbidden` without leaking any fields of the target notification.
  - Excerpts (`postExcerpt`, `commentExcerpt`) only include content from rows already authorized by the notification's `post_id` / `comment_id` relation; if a comment was soft-deleted (`deleted_at IS NOT NULL`), `commentExcerpt` returns `null` (never leaking deleted text). If a post's visibility was later changed to `ONLY_ME` by another user, `postExcerpt` is omitted when the recipient cannot view the post (`canViewerSeePost`).
- **CSRF & Input Validation:**
  - `PATCH /api/notifications/[id]/read` and `POST /api/notifications/read-all` enforce `assertSameOrigin(request)` (`403 Forbidden` on cross-origin mismatch).
  - Invalid UUID path params, invalid cursors, out-of-range limits, or unknown `filter` values return `400 Bad Request` via Zod validation.
- **Deduplication & Concurrency Edge Cases:**
  - Simultaneous duplicate toggle requests (e.g., concurrent `POST_LIKE` or `NEW_FOLLOWER`) hit PostgreSQL `notifications_dedup_uidx` with `ON CONFLICT DO NOTHING` — zero unhandled `23505` errors, at most one DB row, and at most one `rt:events:notification` push.
  - Reciprocal friend requests that atomically auto-accept (`sendFriendRequest` → `AUTO_ACCEPTED`) emit `FRIEND_ACCEPT` (not `FRIEND_REQUEST`) to the original requester.
  - Re-sending an already-pending friend request (`ALREADY_PENDING`) or re-liking an already-liked post/comment emits zero notifications.
- **Deleted Actors / Posts / Comments:**
  - PostgreSQL `ON DELETE CASCADE` on `notifications.actor_id`, `notifications.post_id`, and `notifications.comment_id` automatically cleans up orphaned notifications when an actor account, post, or comment is hard-deleted.
  - If a parent comment is soft-deleted (`deleted_at IS NOT NULL`), the comment row remains, `commentExcerpt` renders as `null`, and the deep-link still safely opens `/posts/<postId>`.
- **Redis Outage / Degraded Mode:**
  - If Redis is unreachable or throws during `GET`/`SET`/`DEL` on `cache:unread:notif:<userId>` or during `publishNotificationEvent`, operations degrade gracefully to PostgreSQL counts and log structured warnings without failing API requests or social mutations.
- **XSS Safety:**
  - All actor names, usernames, and post/comment excerpts render strictly via React text interpolation (zero `dangerouslySetInnerHTML`).

---

## 6. Acceptance Criteria

- [ ] **AC-1 (All 8 Social Triggers Persist & Push Live):** Each of the 8 social triggers (`POST_LIKE`, `POST_COMMENT`, `COMMENT_REPLY`, `COMMENT_LIKE`, `POST_SHARE`, `FRIEND_REQUEST`, `FRIEND_ACCEPT` including reciprocal auto-accept, and `NEW_FOLLOWER`) persists a `notifications` row in PostgreSQL with accurate `recipient_id`, `actor_id`, `type`, `post_id`, and `comment_id`, and publishes a validated `rt:events:notification` event delivered live as `notification:new` to online recipients without page refresh.
- [ ] **AC-2 (Self-Suppression & Chat Separation):** Self-triggered actions (liking/commenting/replying/sharing own post or liking/replying to own comment) NEVER create a `notifications` row or publish `rt:events:notification`; sending direct or group chat messages NEVER creates bell notifications.
- [ ] **AC-3 (Toggle-Spam Deduplication):** Repeatedly toggling `POST_LIKE` (like → unlike → like), `COMMENT_LIKE`, `NEW_FOLLOWER` (follow → unfollow → follow), or `FRIEND_REQUEST` (send → cancel → send) between the same actor, recipient, and target produces at most ONE `notifications` row and ONE live push, with zero unhandled unique-constraint errors.
- [ ] **AC-4 (Redis Unread Count Cache & Invalidation):** `getUnreadNotificationsCount` caches unread counts in Redis at `cache:unread:notif:<userId>` (TTL `300s`), serves subsequent reads from cache, invalidates on new notification insert, single mark-as-read, and mark-all-as-read, and falls back gracefully to PostgreSQL when Redis is unavailable.
- [ ] **AC-5 (Cursor-Paginated Notifications API & Zero N+1):** `GET /api/notifications` supports keyset pagination (`(created_at DESC, id DESC)`) with `filter=all|unread` and zero duplicate/skipped rows across pages, projects actors strictly through `PUBLIC_USER_COLUMNS` (zero `email` leakage), batch-hydrates actors/post/comment excerpts with constant query count, and returns `Cache-Control: no-store`.
- [ ] **AC-6 (Read Mutations, Authorization & CSRF):** `PATCH /api/notifications/[id]/read` and `POST /api/notifications/read-all` enforce Better Auth session checks (`401`), same-origin CSRF checks (`403`), and strict recipient ownership (`403` on another user's notification, `404` on nonexistent ID), updating `is_read` and `read_at` idempotently and returning accurate `unreadCount`.
- [ ] **AC-7 (Real-Time UI, Deep-Links & AppShell Badges):** Authenticated `/notifications` (`noindex, nofollow`, `prefetch: true`) renders `All`/`Unread` tabs, live incoming `notification:new` prepending without refresh, single mark-as-read, mark-all-as-read, cursor `"Load more"`, and working deep-links (`/posts/[id]`, `/posts/[id]#comment-[id]`, `/friends?tab=incoming`, `/u/[username]`); `AppShell` displays SSR + real-time synchronized unread notification badges across desktop and mobile navigation in Light and Dark modes without horizontal overflow.
- [ ] **AC-8 (Automated Verification):** Unit tests, live PostgreSQL + Redis integration tests, multi-browser Playwright E2E tests (desktop + mobile), and `atool verify P5-S3` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) all pass cleanly.
