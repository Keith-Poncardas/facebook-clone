# Implementation Plan: P5-S2 — Real-Time Text-Only Direct & Group Messaging

## 1. Technical Approach

### Architectural Design & Module Boundaries
`P5-S2` implements the unified `apps/web` write path (`ADR-005`) on top of the database schema (`P1-S2`) and Socket.IO + Redis Pub/Sub realtime layer (`P5-S1`) without introducing any new database migrations or duplicating auth/validation logic in `apps/realtime`:

1. **Browser-Safe Messaging Contracts (`apps/web/src/lib/messaging-types.ts`):**
   - Defines DTO interfaces (`ConversationSummaryDto`, `ConversationParticipantDto`, `MessageDto`, `PaginatedConversationsDto`, `PaginatedMessagesDto`, etc.), `DELETED_USER_DISPLAY_NAME = 'Deleted User'`, canonical `buildDirectPairKey(userA, userB)`, opaque base64url keyset cursor codecs (`encodeConversationCursor`/`decodeConversationCursor`, `encodeMessageCursor`/`decodeMessageCursor`), and a lightweight browser event helper (`UNREAD_MESSAGES_EVENT` / `dispatchUnreadMessagesCount`) so `AppShell` stays in sync when `/messages` marks a thread read.

2. **Messaging Domain Service (`apps/web/src/lib/messaging.ts`):**
   - Encapsulates all Drizzle ORM queries, transactions, authorization guards, and post-commit Redis Pub/Sub fan-out behind injectable dependencies (`{ db, publishMessage, publishEvict, now }`) for fast unit testing and isolated PostgreSQL + Redis integration testing.
   - **Batched Zero-N+1 Inbox Hydration (`listConversations`):**
     1. Fetches viewer's page of `conversations` joined with `conversation_participants` ordered by `(COALESCE(conversations.last_message_at, conversations.created_at) DESC, conversations.id DESC)` using keyset cursor `(sortAt, id)` (`limit + 1` lookahead, zero `OFFSET`).
     2. In parallel batched queries for the page's `conversationIds`:
        - Loads all participants joined with `users` via `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`) — never fetching `email`.
        - Loads latest message per conversation via PostgreSQL `DISTINCT ON (messages.conversation_id)` ordered by `(conversation_id, created_at DESC, id DESC)` left-joined to `users` (`PUBLIC_USER_COLUMNS`).
        - Computes per-conversation unread counts (`COUNT(*)` where `messages.created_at > cp.last_read_at AND (messages.sender_id IS NULL OR messages.sender_id <> viewerId)`) grouped by `conversation_id`.
        - Computes viewer's aggregate `totalUnreadMessages` via `getUnreadMessagesCount(db, viewerId)`.
   - **Concurrency & Row-Level Locking:**
     - **Direct Conversation Deduplication:** Computes `directPairKey = userA < userB ? "${userA}:${userB}" : "${userB}:${userA}"`. Uses `INSERT INTO conversations ... ON CONFLICT (direct_pair_key) DO NOTHING` followed by `SELECT` and `INSERT INTO conversation_participants ... ON CONFLICT DO NOTHING` inside a transaction so concurrent DM starts from both users converge cleanly onto one row.
     - **50-Member Group Cap & Leave Auto-Transfer:** `addGroupMembers`, `removeGroupMember`, and `leaveGroupConversation` lock the target row via `SELECT id, type FROM conversations WHERE id = :id FOR UPDATE` before inspecting/mutating `conversation_participants`. On leave, remaining participants are queried ordered by `(joined_at ASC, user_id ASC)` — if `0`, the empty group is deleted; if no `ADMIN` remains, `remaining[0]` is promoted to `ADMIN`.
   - **Post-Commit Best-Effort Pub/Sub Fan-Out:**
     - `sendConversationMessage` commits message insert + `conversations.lastMessageAt` + sender's `conversation_participants.lastReadAt`, then calls `publishMessageEvent` (`rt:events:message`) with all current participant `userId`s (`apps/realtime` emits `message:new` to `conv:<id>` and `message:unread` to `user:<recipientId>` for `recipientId !== senderId`). Never inserts into `notifications`.
     - `removeGroupMember` (`reason: 'removed'`) and `leaveGroupConversation` (`reason: 'left'`) call `publishEvictEvent` (`rt:control:evict`) post-commit so `apps/realtime` immediately evicts the target user's sockets from `conv:<id>`.

3. **Testable Route Handler Factories (`apps/web/src/lib/messaging-route-handlers.ts`) & Thin Route Files:**
   - Follows the exact `post-route-handlers.ts` / `comment-route-handlers.ts` / `realtime-token-route.ts` pattern: all route logic lives in injectable factory functions (`createConversationsGetHandler`, `createConversationMessagesPostHandler`, etc.) and each `apps/web/src/app/api/conversations/**/route.ts` exports `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, and the wired handler.
   - `POST /api/conversations/[id]/messages` enforces:
     1. `assertSameOrigin` (CSRF `403`)
     2. `requireApiSession(request.headers)` (`401`)
     3. `RATE_LIMIT_POLICIES.messagesSend` (`60 / 60s`, keyed by `session.user.id`, `failureMode: 'open'`, `429` + `Retry-After` + `X-RateLimit-*`)
     4. Strict `Content-Type` check requiring `application/json` (rejecting `multipart/form-data` or binary uploads with `415 Unsupported Media Type`)
     5. `sendMessageSchema.strict()` rejecting empty bodies, `> 2,000` chars, and any unexpected attachment/file/image keys (`400 Bad Request`)
     6. `Cache-Control: no-store` on all responses.

4. **Responsive Messenger UI, Live Shell Badges & Entry Points:**
   - **`AppShell` Refactor (`apps/web/src/components/layout/app-shell.tsx`):**
     - Split into outer `<RealtimeProvider userId={user.id}>` and inner `<AppShellInner>` so `<AppShellInner>` can consume `useRealtime()` directly.
     - `<AppShellInner>` tracks live `unreadMessagesCount` initialized from the server prop, increments on `onMessageUnread` (unless user is actively viewing that open conversation), and syncs exact counts on `UNREAD_MESSAGES_EVENT` when `/messages` marks a conversation read.
     - Adds optional `layoutVariant?: 'default' | 'wide'` prop (`'wide'` hides the right sidebar and expands `<main>` to full available width for the desktop Messenger split-pane on `/messages`, leaving all other pages untouched).
     - Replaces the right-sidebar Phase 5 placeholder card with `<ContactsWidget />`.
   - **Server-Computed Initial Unread Counts:**
     - Authenticated pages rendering `AppShell` (`feed`, `friends`, `search`, `settings`, `u/[username]`, `posts/[id]`, `messages`) fetch `getUnreadMessagesCount(db, userId)` in parallel with their existing data loaders so the unread messages badge renders accurately on SSR without client flash.
   - **Messenger Workspace (`/messages` + `apps/web/src/components/messaging/*`):**
     - **Desktop (`md+`):** Side-by-side split pane (320px–360px inbox list + flexible active chat thread pane) with `GroupInfoDialog` for group details & admin controls.
     - **Mobile (`< md`):** Single-pane master/detail view switching cleanly between Inbox List and full-screen Active Chat Thread with a `>= 44px` Back button (`← Conversations`) and zero horizontal overflow.
     - **Real-Time Lifecycle:** Joins active conversation room (`joinConversation`), leaves on switch/unmount (`leaveConversation`), deduplicates incoming `message:new` by `message.id`, auto-marks open conversation read, debounces `emitTypingStart`/`emitTypingStop` (3s inactivity stop, 6s remote typing failsafe), subscribes to presence for DM counterparties and group members, and locks/removes evicted conversations immediately on `onConversationEvicted`.
     - **Strict Text-Only Composer:** Plain multiline `<textarea>` (`maxLength={2000}`, character counter near limit, `Enter` to send / `Shift+Enter` newline) with zero file inputs or attachment controls.
   - **Contacts Widget & Profile `"Message"` Button:**
     - `ContactsWidget` displays accepted friends (fetched via `GET /api/friends?limit=15`), subscribes to their presence via `useRealtime()`, renders live green online dots, and opens/creates a DM on click (`POST /api/conversations/direct` → `/messages?c=<id>`).
     - `ProfileSocialPanel` adds a `"Message"` button for authenticated viewers on other users' `/u/[username]` pages (`POST /api/conversations/direct` → `/messages?c=<id>`).
   - **Tailwind CSS v4 & `shadcn/ui` Token Usage:**
     - Uses existing semantic OKLCH CSS variables (`bg-card`, `bg-muted`, `bg-primary`, `text-primary-foreground`, `bg-destructive`, `border-border`, `ring-ring`) and `shadcn/ui` primitives (`Avatar`, `Button`, `Card`, `Dialog`, `Input`, `EmptyState`, `Skeleton`) for seamless Light/Dark mode parity (`workflow.design.enabled: false`).

---

## 2. Planned File Changes

### Create
- `apps/web/src/lib/messaging-types.ts` — Browser-safe DTO types, `DELETED_USER_DISPLAY_NAME`, `buildDirectPairKey`, display name formatter, keyset cursor codecs, and `UNREAD_MESSAGES_EVENT` helper.
- `apps/web/src/lib/messaging.ts` — Authoritative Drizzle messaging domain service (`getUnreadMessagesCount`, `listConversations`, `getConversationDetail`, `createOrGetDirectConversation`, `createGroupConversation`, `renameGroupConversation`, `addGroupMembers`, `removeGroupMember`, `leaveGroupConversation`, `listConversationMessages`, `sendConversationMessage`, `markConversationRead`).
- `apps/web/src/lib/messaging-route-handlers.ts` — Injectable Next.js Route Handler factories for all 12 messaging endpoints with CSRF, auth, strict JSON/text-only checks, rate limiting, and sanitized error handling.
- `apps/web/src/app/api/conversations/route.ts` — `GET /api/conversations`
- `apps/web/src/app/api/conversations/unread-count/route.ts` — `GET /api/conversations/unread-count`
- `apps/web/src/app/api/conversations/direct/route.ts` — `POST /api/conversations/direct`
- `apps/web/src/app/api/conversations/group/route.ts` — `POST /api/conversations/group`
- `apps/web/src/app/api/conversations/[id]/route.ts` — `GET`, `PATCH /api/conversations/[id]`
- `apps/web/src/app/api/conversations/[id]/members/route.ts` — `POST /api/conversations/[id]/members`
- `apps/web/src/app/api/conversations/[id]/members/[userId]/route.ts` — `DELETE /api/conversations/[id]/members/[userId]`
- `apps/web/src/app/api/conversations/[id]/leave/route.ts` — `POST /api/conversations/[id]/leave`
- `apps/web/src/app/api/conversations/[id]/messages/route.ts` — `GET`, `POST /api/conversations/[id]/messages`
- `apps/web/src/app/api/conversations/[id]/read/route.ts` — `POST /api/conversations/[id]/read`
- `apps/web/src/app/messages/page.tsx` — Authenticated `/messages` SSR page (`noindex, nofollow`, supports `?c=<conversationId>`).
- `apps/web/src/components/messaging/messenger-view.tsx` — Main responsive split-pane / mobile Messenger workspace wired to `useRealtime()`.
- `apps/web/src/components/messaging/conversation-list.tsx` — Inbox list with unread badges, online dots, previews, cursor load-more, and New DM / New Group triggers.
- `apps/web/src/components/messaging/chat-thread.tsx` — Active message thread, `"Deleted User"` rendering, older-message cursor loading, typing indicator bar, eviction/deleted-partner banner, and strict text-only composer.
- `apps/web/src/components/messaging/new-direct-dialog.tsx` — Modal to search users or select friends and open a 1-on-1 DM.
- `apps/web/src/components/messaging/new-group-dialog.tsx` — Modal to name a group and pick up to 49 other members (`N / 50` counter).
- `apps/web/src/components/messaging/group-info-dialog.tsx` — Modal displaying group participants, online dots, `ADMIN`-only Rename / Add Members / Remove Member controls, and Leave Group confirmation.
- `apps/web/src/components/messaging/contacts-widget.tsx` — Right-sidebar live Contacts widget showing accepted friends with real-time online presence dots and click-to-message.
- `apps/web/src/lib/__tests__/messaging-types.test.ts` — Unit tests for pair keys, cursor codecs, and display-name formatting.
- `apps/web/src/lib/__tests__/messaging-route-handlers.test.ts` — Unit tests for route handler auth, CSRF, strict text-only `415`/`400`, rate limit `429`, and validation boundaries.
- `apps/web/src/lib/__tests__/messaging.integration.test.ts` — Live PostgreSQL + Redis integration test suite for concurrency, auth isolation, 50-member cap, admin transfer, empty-group cleanup, Pub/Sub eviction/message publishing, cursor pagination, and `"Deleted User"` handling.
- `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx` — Testing Library tests for real-time delivery/dedup, typing indicator, presence dots, eviction UI lock, `"Deleted User"`, mobile layout switching, and text-only composer.
- `apps/web/src/components/messaging/__tests__/contacts-widget.test.tsx` — Testing Library tests for live online presence dots and DM navigation.
- `apps/web/e2e/messaging.spec.ts` — Two-browser Playwright E2E test covering real-time 1-on-1 messaging, typing indicator, unread badge sync, group creation/rename, and immediate kicked-member eviction across desktop and mobile viewports.

### Modify
- `apps/web/src/components/layout/nav-items.ts` — Change `messages` nav item `prefetch` from `false` to `true`.
- `apps/web/src/components/layout/app-shell.tsx` — Split outer `<RealtimeProvider>` and inner `<AppShellInner>` for live unread badge subscription (`onMessageUnread` + `UNREAD_MESSAGES_EVENT`), add `layoutVariant?: 'default' | 'wide'`, and replace right-sidebar placeholder card with `<ContactsWidget />`.
- `apps/web/src/components/social/profile-social-panel.tsx` — Add authenticated `"Message"` button on other users' profiles (`POST /api/conversations/direct` → `/messages?c=<id>`).
- `apps/web/src/app/feed/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell`.
- `apps/web/src/app/friends/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell`.
- `apps/web/src/app/search/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell`.
- `apps/web/src/app/settings/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell`.
- `apps/web/src/app/u/[username]/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell` when authenticated.
- `apps/web/src/app/posts/[id]/page.tsx` — Pass server-computed `unreadMessagesCount` to `AppShell` when authenticated.
- `apps/web/playwright.config.ts` — Forward `REALTIME_TOKEN_SECRET` to `apps/web` and run `apps/realtime` alongside `apps/web` in `webServer` so real-time two-browser Playwright E2E tests execute against a live Socket.IO + Redis Pub/Sub bridge.

---

## 3. Data & Migration Plan

**None.** All required tables (`conversations`, `conversation_participants`, `messages`), enums (`conversation_type_enum`, `participant_role_enum`), constraints (`conversations_type_fields_check`, `messages_body_length_check`), unique indexes (`conversations_direct_pair_uidx`), and performance indexes (`conversations_last_message_at_idx`, `conv_participants_user_conv_idx`, `conv_participants_conv_joined_idx`, `messages_conv_created_id_idx`) were already created and verified in `P1-S2` (`packages/db/src/schema/messaging.ts`).

---

## 4. Verification & Test Strategy

| Acceptance Criteria | Automated Verification Coverage |
|---|---|
| **AC-1 (Real-Time Delivery)** | `messaging.integration.test.ts` verifies PostgreSQL persistence + live Redis `rt:events:message` payload; `messenger-view.test.tsx` verifies live `onMessageNew` append & sender deduplication; `e2e/messaging.spec.ts` verifies two separate browser sessions receiving 1-on-1 and group messages in real time without refresh. |
| **AC-2 (Canonical DM Deduplication)** | `messaging-types.test.ts` tests `buildDirectPairKey`; `messaging.integration.test.ts` tests self-DM `400`, nonexistent user `404`, and `Promise.all` simultaneous DM creation resolving to one `conversations` row. |
| **AC-3 (Non-Participant Isolation & Immediate Eviction)** | `messaging.integration.test.ts` asserts `403` for non-participants on detail, messages, send, read, rename, add/remove member, and leave, plus live Redis `rt:control:evict` on kick; `messenger-view.test.tsx` verifies UI lockout on `onConversationEvicted`; `e2e/messaging.spec.ts` verifies a kicked group member is immediately evicted from live updates in their open browser. |
| **AC-4 (Group Admin Controls & 50-Member Cap)** | `messaging.integration.test.ts` verifies `ADMIN` rename/add/remove succeed, non-admin `MEMBER` gets `403`, creating >50 fails, and concurrent `FOR UPDATE` member additions attempting to exceed 50 reject overflow with `409 Conflict`. |
| **AC-5 (Group Leave Auto-Transfer & Empty Cleanup)** | `messaging.integration.test.ts` verifies sole-admin leave transfers `ADMIN` to oldest `joined_at ASC` member, last-member leave deletes the group conversation row, and `rt:control:evict` (`reason: 'left'`) is published. |
| **AC-6 (Strict Text-Only, Length & Rate Limit)** | `messaging-route-handlers.test.ts` verifies `multipart/form-data` → `415`, JSON with extra `attachments`/`files`/`image` keys → `400`, empty or `2,001`-char body → `400`, and `RATE_LIMIT_POLICIES.messagesSend` throttle → `429` with `Retry-After`; `messaging.integration.test.ts` asserts zero rows inserted into `notifications`; `messenger-view.test.tsx` asserts zero `<input type="file">` elements exist. |
| **AC-7 (Cursor Pagination & Deleted User)** | `messaging.integration.test.ts` verifies multi-page inbox and message history cursor pagination with zero duplicates/skips, `sender_id = NULL` returning `'Deleted User'`, and deleted-partner `DIRECT` conversation remaining readable while returning `409` on send. |
| **AC-8 (Unread Badges, Presence & Typing)** | `messaging.integration.test.ts` verifies unread counts vs `last_read_at` and `markConversationRead`; `messenger-view.test.tsx` & `contacts-widget.test.tsx` verify live `onMessageUnread`, `onTypingUpdate`, `queryPresence`/`onPresenceUpdate` green online dots; `e2e/messaging.spec.ts` verifies live typing indicator and badge updates. |
| **AC-9 (Responsive Mobile/Desktop UI & Profile Entry)** | `messenger-view.test.tsx` tests mobile list↔thread Back navigation; `e2e/messaging.spec.ts` executes on both `desktop-chromium` and `mobile-chromium` projects (verifying zero horizontal overflow and `/u/[username]` `"Message"` launch). |
| **AC-10 (Full Automated Checks)** | Run `atool verify P5-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm --filter @repo/web test:integration`, and `pnpm --filter @repo/web test:e2e -- e2e/messaging.spec.ts`. |
