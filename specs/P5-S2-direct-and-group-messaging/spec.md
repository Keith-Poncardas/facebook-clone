---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T10:28:39Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P5-S2 — Real-Time Text-Only Direct & Group Messaging

## 1. Traceability
- **Roadmap Phase:** `PHASE-5` (*Real-Time Infrastructure, Messaging & Notifications*)
- **Specification ID:** `P5-S2` (`direct-and-group-messaging`)
- **Depends On:** `P5-S1` (`IMPLEMENTED`), `P2-S4` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 2 & Section 5 (Unified write path in `apps/web` + Redis Pub/Sub fan-out to `apps/realtime`)
  - `docs/context/project-context.md` Section 3 (Authenticated user & contextual Group Chat Admin role)
  - `docs/context/project-context.md` Section 4.7 (Direct 1-on-1 messaging, Group chats up to 50 members, creator `ADMIN` rename/add/remove, leave with oldest-member admin auto-transfer & empty-group deletion, strict text-only `1..2,000` chars, cursor-paginated history, unread badges, online presence, typing indicators)
  - `docs/context/project-context.md` Section 4.8 (Chat messages use the dedicated Messaging unread badge and NEVER generate bell notifications)
  - `docs/context/project-context.md` Section 4.9 (Anonymized sent messages with `senderId = NULL` render as `"Deleted User"`)
  - `docs/context/project-context.md` Section 4.11 (Mobile-first chat layout & desktop split-pane Messenger layout in Light/Dark theme)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (Strict membership/role authorization, Zod validation, Redis rate limiting, cursor pagination, zero N+1 queries, XSS-safe rendering, sanitized errors)
  - `docs/database/architecture.md` Section 2.5 (`conversations`, `conversation_participants`, `messages`), Section 2.7 (`rt:events:message`, `rt:control:evict`, `presence:user:<userId>`), Section 3.1 #5 (Inbox & cursor-paginated history queries), Section 4.1 (`FOR UPDATE` 50-member group cap & DB constraints), Section 6 #4 & #6 (`direct_pair_key` & `last_read_at` watermark)
  - `.agentic/memory/decisions.md` `ADR-005`, `ADR-007`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P5-S2`)

## 2. Objective & Scope

### Objective
Deliver complete Messenger-like real-time **text-only** 1-on-1 direct messaging and group messaging (up to 50 members) following the unified `apps/web` write path (`ADR-005`). All persistent messaging and group-management mutations execute through authenticated, CSRF-protected, Zod-validated, rate-limited Next.js Route Handlers in `apps/web`, commit to PostgreSQL via Drizzle ORM, and publish fan-out/control events over Redis Pub/Sub (`rt:events:message`, `rt:control:evict`) to `apps/realtime` for instant Socket.IO delivery, eviction, online presence dots, and typing indicators across a responsive mobile and desktop Messenger UI.

### In Scope
- **Messaging Domain Service & Unified Write APIs (`apps/web`):**
  - Conversation inbox & unread count queries (`GET /api/conversations`, `GET /api/conversations/unread-count`).
  - Race-safe 1-on-1 Direct Message creation/lookup via canonical `direct_pair_key` (`POST /api/conversations/direct`).
  - Group Chat creation (`POST /api/conversations/group`), group detail (`GET /api/conversations/[id]`), `ADMIN`-only rename (`PATCH /api/conversations/[id]`), transactional `FOR UPDATE` `ADMIN`-only member additions capped at `<= 50` total (`POST /api/conversations/[id]/members`), `ADMIN`-only member removal with immediate `rt:control:evict` (`DELETE /api/conversations/[id]/members/[userId]`), and member leave with transactional oldest-member `ADMIN` auto-transfer, empty-group deletion, and `rt:control:evict` (`POST /api/conversations/[id]/leave`).
  - Strict text-only message creation (`POST /api/conversations/[id]/messages`, `1..2,000` chars, rejecting non-JSON/multipart and unexpected attachment fields, rate-limited via `RATE_LIMIT_POLICIES.messagesSend`, publishing `rt:events:message` post-commit).
  - Cursor-paginated reverse-chronological message history (`GET /api/conversations/[id]/messages`, rendering `senderId = NULL` as `"Deleted User"`).
  - Per-conversation read watermark update (`POST /api/conversations/[id]/read`) updating `conversation_participants.last_read_at`.
- **Responsive Messenger UI & Shell Integrations (`apps/web`):**
  - Authenticated `/messages` page (`robots: noindex, nofollow`), enabling `prefetch: true` on the `/messages` nav item in `nav-items.ts`.
  - Purpose-built **mobile** layout (conversation list ↔ full-screen chat view with Back navigation, touch-friendly `>= 44px` controls, no horizontal overflow) and **desktop** split-pane Messenger layout (conversation inbox sidebar + active chat thread + group management dialog/panel) with Light/Dark theme parity.
  - Real-time integration via `useRealtime()` (`P5-S1`): live incoming `message:new` appending without page refresh, live `message:unread` badge increments, debounced `typing:start`/`typing:stop` & `typing:update` display, `queryPresence`/`subscribePresence`/`presence:update` green online dots, and immediate `conversation:evicted` UI lock/removal.
  - Dialogs for **New Direct Message**, **New Group Chat** (live `N / 50` member counter), and **Group Info / Manage Members** (rename, add/remove members for `ADMIN`, Leave Group for all members).
  - **Live Unread Messages Badge in `AppShell`:** Server-rendered initial `unreadMessagesCount` on authenticated pages plus client-side live updates when `message:unread` arrives or a thread is marked read.
  - **Right-Sidebar `Contacts` Widget in `AppShell`:** Replaces the Phase 5 placeholder card with accepted friends, live online presence dots, and one-click `"Message"` launch into `/messages?c=<conversationId>`.
  - **Profile `"Message"` Action:** Adds a `"Message"` button on other users' `/u/[username]` profiles (when authenticated) to open or start a 1-on-1 DM directly.
- **Automated Testing:**
  - Unit tests (`apps/web`) covering messaging domain rules, cursor encoding/decoding, text-only strict schema rejection, and Messenger/Contacts UI components (Testing Library).
  - Live PostgreSQL + Redis integration tests (`apps/web`) verifying: non-member `403` isolation, canonical DM deduplication under concurrent creation, `FOR UPDATE` 50-member group cap enforcement, `ADMIN`-only guard (`403` for `MEMBER`), sole-admin leave auto-transfer (`joined_at ASC`), last-member empty-group deletion, `rt:control:evict` publication on kick/leave, `rt:events:message` publication, `"Deleted User"` rendering, and text-only/attachment rejection.
  - Multi-browser Playwright E2E test verifying two authenticated users exchanging messages in real time without page refresh (including typing indicator, unread badge sync, and immediate group-kick eviction) across mobile and desktop viewports.

### Out of Scope
- Image, video, audio, document, or any file attachments in messages (strictly **text-only** in v1 per Project Context §4.7).
- Message editing, message deletion, message reactions, or per-message `"Seen by"` read receipts (explicitly out of scope for v1).
- Bell notifications for chat messages (chat uses the Messaging unread badge only; 8-event social bell notifications are implemented in **`P5-S3`**).
- User blocking or message request filtering (deferred to v2).
- Leaving or deleting 1-on-1 `DIRECT` conversations (only `GROUP` conversations support leave/delete).

## 3. Functional Requirements

### 3.1 Direct Conversations (1-on-1)
1. **Create or Retrieve Direct Conversation (`POST /api/conversations/direct`):**
   - Any authenticated user can start or resume a 1-on-1 conversation with any other existing registered user (does **not** require friendship).
   - Rejects self-messaging (`recipientId === session.user.id`) with `400 Bad Request` (`VALIDATION_ERROR`).
   - Returns `404 Not Found` if `recipientId` does not correspond to an existing user.
   - Computes canonical `directPairKey = userA < userB ? "${userA}:${userB}" : "${userB}:${userA}"` (matching `conversations.direct_pair_key` unique index).
   - Concurrency-safe: simultaneous `POST /api/conversations/direct` calls between User A and User B MUST resolve to the exact same `conversations` row with both users present as `MEMBER` in `conversation_participants` (no duplicate DM threads, no unhandled `23505` errors).
   - Returns `201 Created` when a new conversation row was created, or `200 OK` when an existing DM was returned, with `{ conversation, created: boolean }`.
2. **Deleted Direct-Message Partner Handling:**
   - If the other participant of a `DIRECT` conversation deletes their account (`P2-S4`), their `conversation_participants` row cascades and their sent messages have `sender_id = NULL`.
   - The surviving participant MUST still see the conversation in their inbox and view full message history, with the partner title and anonymized messages rendered as `"Deleted User"`.
   - Attempting to send a new message to a `DIRECT` conversation with fewer than 2 remaining active participants MUST be rejected with `409 Conflict` (`"This conversation is unavailable because the other user deleted their account."`), and the UI MUST disable the composer with an explanatory banner.

### 3.2 Group Conversations (Max 50 Members)
1. **Create Group Chat (`POST /api/conversations/group`):**
   - Validates `createGroupConversationSchema` (`name` trimmed `1..100` chars; `memberIds` array of `1..49` unique valid UUIDs).
   - Rejects if `memberIds` includes the authenticated creator's own ID (`400 Bad Request`) or if total participants (`1 + memberIds.length`) would exceed `50` (`LIMITS.GROUP_CHAT_MAX_MEMBERS`).
   - Verifies every user ID in `memberIds` exists in `users`; if any ID does not exist, rejects with `404 Not Found` without creating partial rows.
   - Atomically inserts `conversations` (`type = 'GROUP'`, `directPairKey = null`, `name`, `createdById = creatorId`) and inserts creator (`role = 'ADMIN'`) + all `memberIds` (`role = 'MEMBER'`) in `conversation_participants`.
   - Returns `201 Created` with `{ conversation }` (full hydrated group detail).
2. **Rename Group (`PATCH /api/conversations/[id]`):**
   - Validates `renameGroupSchema` (`name` trimmed `1..100` chars).
   - Rejects non-existent conversations (`404`), `DIRECT` conversations (`400`), non-participants (`403`), and non-admin `MEMBER`s (`403`).
   - Updates `conversations.name` and `conversations.updatedAt` and returns `200 OK` with `{ conversation }`.
3. **Add Group Members (`POST /api/conversations/[id]/members`):**
   - Validates `addGroupMembersSchema` (`memberIds` array of `1..49` unique UUIDs).
   - Runs inside a PostgreSQL transaction locking the conversation row via `SELECT id, type FROM conversations WHERE id = :id FOR UPDATE`:
     - Returns `404` if conversation does not exist, `400` if `type !== 'GROUP'`.
     - Returns `403` if caller is not a participant or does not have `role === 'ADMIN'`.
     - Verifies all requested `memberIds` exist in `users` (`404` if any missing).
     - Filters out users who are already participants (idempotent for already-present IDs).
     - Checks `currentParticipantCount + newlyAddedCount <= 50`. If exceeded, aborts the transaction and returns `409 Conflict` (`"Group chats cannot exceed 50 members."`).
     - Inserts new participants with `role = 'MEMBER'`, `lastReadAt = now()`, `joinedAt = now()`, and updates `conversations.updatedAt`.
   - Returns `200 OK` with `{ conversation, addedUserIds }`.
4. **Remove Group Member / Admin Kick (`DELETE /api/conversations/[id]/members/[userId]`):**
   - Rejects self-removal (`userId === session.user.id`) with `400 Bad Request` (directing callers to `POST /api/conversations/[id]/leave`).
   - Runs inside a PostgreSQL transaction locking the `conversations` row (`FOR UPDATE`):
     - Returns `404` if conversation does not exist, `400` if `type !== 'GROUP'`.
     - Returns `403` if caller is not a participant or does not have `role === 'ADMIN'`.
     - Returns `404` if target `userId` is not currently a participant of the group.
     - Deletes target's `conversation_participants` row and updates `conversations.updatedAt`.
   - **Post-commit:** Publishes `rt:control:evict` (`{ userId: targetUserId, conversationId, reason: 'removed' }`) via `publishEvictEvent` (best-effort) so `apps/realtime` immediately removes all sockets of the kicked user from `conv:<conversationId>` and emits `conversation:evicted`.
   - Returns `200 OK` with `{ removed: true, conversationId, userId: targetUserId }`.
5. **Leave Group (`POST /api/conversations/[id]/leave`):**
   - Runs inside a PostgreSQL transaction locking the `conversations` row (`FOR UPDATE`):
     - Returns `404` if conversation does not exist, `400` if `type !== 'GROUP'`.
     - Returns `403` if caller is not a participant.
     - Deletes caller's `conversation_participants` row.
     - Queries remaining participants ordered by `(joined_at ASC, user_id ASC)`:
       - **Last member left (`remaining.length === 0`):** Deletes the `conversations` row (cascading messages) and reports `groupDeleted: true, promotedAdminUserId: null`.
       - **No `ADMIN` remains (`remaining.length > 0` and none has `role === 'ADMIN'`):** Promotes `remaining[0]` (oldest remaining member) to `role = 'ADMIN'` and reports `groupDeleted: false, promotedAdminUserId: remaining[0].userId`.
       - **At least one `ADMIN` remains:** Updates `conversations.updatedAt` and reports `groupDeleted: false, promotedAdminUserId: null`.
   - **Post-commit:** Publishes `rt:control:evict` (`{ userId: session.user.id, conversationId, reason: 'left' }`) via `publishEvictEvent` (best-effort).
   - Returns `200 OK` with `{ left: true, conversationId, groupDeleted, promotedAdminUserId }`.

### 3.3 Text-Only Messaging, History, Inbox & Unread Watermarks
1. **List Inbox Conversations (`GET /api/conversations`):**
   - Returns only conversations where the authenticated viewer is a row in `conversation_participants`.
   - Ordered by `(COALESCE(conversations.last_message_at, conversations.created_at) DESC, conversations.id DESC)` using opaque base64url keyset cursor pagination (`limit` `1..50`, default `20`; zero `OFFSET`).
   - Hydrates in batched queries (zero N+1 queries):
     - Participant summaries using `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`) + `role` + `joinedAt`.
     - Latest message preview (`id`, `senderId`, `senderDisplayName`, `body`, `createdAt`) or `null` if no messages exist yet.
     - Per-conversation `unreadCount`: count of `messages` in that conversation where `created_at > cp.last_read_at AND (sender_id IS NULL OR sender_id <> viewerId)`.
     - Viewer's aggregate `totalUnreadMessages` across all their conversations.
2. **Get Conversation Detail (`GET /api/conversations/[id]`):**
   - Validates UUID (`400`), checks conversation existence (`404`), enforces viewer participation (`403` for non-participants).
   - Returns hydrated `ConversationDetailDto` (type, name, participants via `PUBLIC_USER_COLUMNS`, `myRole`, `unreadCount`, `lastMessageAt`, `createdAt`, `canSend`).
3. **Get Cursor-Paginated Message History (`GET /api/conversations/[id]/messages`):**
   - Validates UUID (`400`), checks conversation existence (`404`), enforces viewer participation (`403` for non-participants).
   - Queries `messages WHERE conversation_id = :id` ordered by `(created_at DESC, id DESC)` using keyset cursor `{ createdAt, id }` (`limit` `1..50`, default `30`).
   - `LEFT JOIN`s `users` selecting `PUBLIC_USER_COLUMNS` only; when `senderId === null`, returns `senderId: null, sender: null, senderDisplayName: 'Deleted User'`.
4. **Send Text-Only Message (`POST /api/conversations/[id]/messages`):**
   - Enforces `assertSameOrigin` (CSRF `403`), `requireApiSession` (`401`), and `RATE_LIMIT_POLICIES.messagesSend` (`60` requests / `60s`, keyed by `session.user.id`, `failureMode: 'open'`; returns `429` with `Retry-After` and `X-RateLimit-*` when exceeded).
   - Rejects non-JSON `Content-Type` (including `multipart/form-data`) with `415 Unsupported Media Type` (or `400` on malformed JSON).
   - Validates request JSON strictly against `sendMessageSchema` (`z.object({ body: z.string().trim().min(1).max(2000) }).strict()`):
     - Rejects empty/whitespace-only messages, messages `> 2,000` characters, and any extra fields (such as `attachments`, `files`, `image`, `mediaAssetIds`) with `400 Bad Request`.
   - Inside PostgreSQL transaction:
     - Verifies conversation exists (`404`) and caller is a participant (`403`).
     - Fetches all current participant user IDs for the conversation; if `type === 'DIRECT'` and `participantUserIds.length < 2`, rejects with `409 Conflict`.
     - Inserts into `messages` (`conversationId`, `senderId: session.user.id`, `body`, `createdAt: now`).
     - Updates `conversations.lastMessageAt = now`, `conversations.updatedAt = now`.
     - Updates caller's `conversation_participants.lastReadAt = now`.
   - **NEVER** creates a row in `notifications` (Project Context §4.8).
   - **Post-commit (best-effort):** Publishes `rt:events:message` via `publishMessageEvent` containing `{ conversationId, recipientUserIds, message }` matching `realtimeMessageEventSchema`.
   - Responds `201 Created` with `Cache-Control: no-store`, `X-RateLimit-*` headers, and `{ message }`.
5. **Mark Conversation Read (`POST /api/conversations/[id]/read`):**
   - Enforces CSRF (`403`), auth (`401`), UUID (`400`), conversation exists (`404`), and participant check (`403`).
   - Updates `conversation_participants.lastReadAt = now()` for `(conversationId, session.user.id)`.
   - Responds `200 OK` with `{ conversationId, lastReadAt, totalUnreadMessages }`.
6. **Unread Messages Count (`GET /api/conversations/unread-count`):**
   - Enforces auth (`401`). Computes the viewer's total unread message count across all conversations using indexed joins on `conversation_participants` and `messages`.
   - Responds `200 OK` with `Cache-Control: no-store` and `{ unreadMessagesCount }`.

### 3.4 Responsive Messenger UI, Real-Time Sync & Shell Integration
1. **Route & Metadata:**
   - `/messages` (`apps/web/src/app/messages/page.tsx`) requires authentication via `requirePageSession('/messages')`, sets `export const dynamic = 'force-dynamic'`, and emits `robots: { index: false, follow: false }`.
   - Supports deep-linking via query param `?c=<conversationId>` (selecting that conversation automatically on load if the user is a participant; ignoring/clearing cleanly if invalid or unauthorized).
   - Update `PRIMARY_NAV_ITEMS` in `apps/web/src/components/layout/nav-items.ts` to set `prefetch: true` on `messages`.
2. **Responsive Layouts (Light & Dark Mode via Tailwind + shadcn/ui):**
   - **Desktop (`md+`):** Split-pane Messenger workspace inside `AppShell` (wide main layout without the right sidebar so the inbox list and active conversation thread sit comfortably side by side, with a collapsible/modal Group Info panel).
   - **Mobile (`< md`):** Single-pane flow showing either the Conversation Inbox list OR the active full-screen Chat Thread with a Back button (`← Conversations`), sticky header, scrollable message history, typing indicator bar, and touch-friendly (`>= 44px`) text-only composer (zero file/image upload triggers).
3. **Real-Time Client Behavior (`useRealtime()`):**
   - Joins active conversation room (`joinConversation(id)`) when opened and leaves (`leaveConversation(id)`) when switching away or unmounting.
   - `onMessageNew`: deduplicates by `message.id`, appends to the open thread, scrolls cleanly when near bottom (or on own send), updates inbox preview & brings conversation to top, and calls `POST /api/conversations/[id]/read` while the conversation is actively open.
   - `onMessageUnread`: updates inactive conversation unread counts in the inbox (and triggers inbox refresh if a brand-new conversation was started by another user) and increments the global `AppShell` unread messages badge in real time across all pages.
   - Typing indicators: emits `emitTypingStart(conversationId)` (throttled/debounced while typing) and `emitTypingStop(conversationId)` on send, empty input, blur, or 3-second inactivity timeout; listens to `onTypingUpdate` to render `"<Name> is typing..."` (or `"Several people are typing..."`) with an automatic 6-second client expiry failsafe.
   - Online presence: calls `queryPresence` + `subscribePresence` for DM counterparties, active group members, and right-sidebar Contacts, and listens to `onPresenceUpdate` to toggle green online indicator dots in real time without touching PostgreSQL.
   - Room eviction: listens to `onConversationEvicted` — immediately clears active typing, displays a clear eviction notice (`"You were removed from this group."` / `"You left this group."`), disables the composer, and removes the conversation from the inbox list.
4. **Composer & Conversation Management Dialogs:**
   - **New Direct Message Dialog:** Search registered users (`GET /api/search?type=users&q=...`) or select from friends list; creates/opens DM via `POST /api/conversations/direct`.
   - **New Group Chat Dialog:** Group name input (`1..100` chars), user search + multi-select chips with live `N / 50` member count indicator; creates group via `POST /api/conversations/group`.
   - **Group Info & Management Dialog:** Displays group name, member count (`N / 50`), participant list (`ADMIN` badge + online dot).
     - `ADMIN`-only controls: Rename Group form, Add Members search/picker (disabled when at 50 members), and Remove Member action per non-self member.
     - All group members: Leave Group button with confirmation warning (noting admin handoff if sole admin, or group deletion if last member).
   - **Text-Only Enforcement in UI:** Message composer provides a plain multiline `<textarea>` (`maxLength={2000}`, character counter near cap, `Enter` to send / `Shift+Enter` for newline, Send button) with **no** file input, image picker, or attachment button.
5. **Shell & Profile Entry Points:**
   - **`AppShell` Unread Messages Badge:** Authenticated server pages pass initial `unreadMessagesCount` (computed via `getUnreadMessagesCount`) into `AppShell`; `AppShell` also listens to `useRealtime().onMessageUnread` and read-sync events so desktop navbar, left sidebar, mobile bottom nav, and mobile drawer badges stay live without refresh.
   - **`AppShell` Right-Sidebar `Contacts` Widget:** Replaces the Phase 5 placeholder card with accepted friends (`initialContacts` or fetched via `/api/friends`), live online presence dots (`useRealtime()`), and click-to-message launching `/messages?c=<id>`.
   - **Profile `"Message"` Button:** In `ProfileSocialPanel` (`/u/[username]`), authenticated users viewing another user's profile get a `"Message"` button that calls `POST /api/conversations/direct` and navigates to `/messages?c=<id>`.

## 4. Data & Interface Contracts

### 4.1 Database Schema (No New Migrations Required)
Uses the existing tables, constraints, and indexes already created and verified in `P1-S2` (`packages/db/src/schema/messaging.ts`):
- `conversations`: `id`, `type` (`DIRECT` | `GROUP`), `direct_pair_key` (`UNIQUE WHERE NOT NULL`), `name` (`varchar(100)`), `created_by_id`, `last_message_at`, `created_at`, `updated_at`.
- `conversation_participants`: PK `(conversation_id, user_id)`, `role` (`MEMBER` | `ADMIN`), `last_read_at`, `joined_at`, indexes `(user_id, conversation_id)` and `(conversation_id, joined_at ASC)`.
- `messages`: `id`, `conversation_id`, `sender_id` (`ON DELETE SET NULL`), `body` (`CHECK char_length(body) BETWEEN 1 AND 2000`), `created_at`, index `(conversation_id, created_at DESC, id DESC)`.

### 4.2 Shared Zod Contracts (`packages/shared`)
Reuses existing schemas from `packages/shared/src/schemas/messaging.ts` and `packages/shared/src/realtime.ts`:
- `sendMessageSchema` (`.strict()` text-only `1..2,000` chars)
- `createDirectConversationSchema` (`{ recipientId }`)
- `createGroupConversationSchema` (`{ name, memberIds }`, max 49 other members)
- `renameGroupSchema` (`{ name }`)
- `addGroupMembersSchema` (`{ memberIds }`)
- `realtimeMessageEventSchema` (`rt:events:message`), `realtimeEvictEventSchema` (`rt:control:evict`)

### 4.3 HTTP API Contract Summary (`apps/web`)

| Method & Path | Auth / CSRF / Rate Limit | Request | Success Response | Key Error Statuses |
|---|---|---|---|---|
| `GET /api/conversations` | Auth | `?cursor=&limit=` (`1..50`, def `20`) | `200` `{ items, nextCursor, totalUnreadMessages }` | `401`, `400` |
| `GET /api/conversations/unread-count` | Auth | — | `200` `{ unreadMessagesCount }` | `401` |
| `POST /api/conversations/direct` | Auth + CSRF | `{ recipientId }` | `200`/`201` `{ conversation, created }` | `400`, `401`, `403`, `404` |
| `POST /api/conversations/group` | Auth + CSRF | `{ name, memberIds }` | `201` `{ conversation }` | `400`, `401`, `403`, `404` |
| `GET /api/conversations/[id]` | Auth | — | `200` `{ conversation }` | `400`, `401`, `403`, `404` |
| `PATCH /api/conversations/[id]` | Auth + CSRF | `{ name }` | `200` `{ conversation }` | `400`, `401`, `403`, `404` |
| `POST /api/conversations/[id]/members` | Auth + CSRF | `{ memberIds }` | `200` `{ conversation, addedUserIds }` | `400`, `401`, `403`, `404`, `409` |
| `DELETE /api/conversations/[id]/members/[userId]` | Auth + CSRF | — | `200` `{ removed: true, conversationId, userId }` | `400`, `401`, `403`, `404` |
| `POST /api/conversations/[id]/leave` | Auth + CSRF | — | `200` `{ left: true, conversationId, groupDeleted, promotedAdminUserId }` | `400`, `401`, `403`, `404` |
| `GET /api/conversations/[id]/messages` | Auth | `?cursor=&limit=` (`1..50`, def `30`) | `200` `{ items, nextCursor }` | `400`, `401`, `403`, `404` |
| `POST /api/conversations/[id]/messages` | Auth + CSRF + `messagesSend` (`60/60s`) | `{ body }` (strict JSON) | `201` `{ message }` | `400`, `401`, `403`, `404`, `409`, `415`, `429` |
| `POST /api/conversations/[id]/read` | Auth + CSRF | — | `200` `{ conversationId, lastReadAt, totalUnreadMessages }` | `400`, `401`, `403`, `404` |

All authenticated API responses emit `Cache-Control: no-store`.

### 4.4 Core DTO Shapes (`apps/web/src/lib/messaging-types.ts`)
- `ConversationParticipantDto`: `{ userId, name, username, image, role: 'MEMBER' | 'ADMIN', joinedAt }` (derived strictly from `PUBLIC_USER_COLUMNS` — zero private fields).
- `MessageDto`: `{ id, conversationId, senderId: string | null, sender: { id, name, username, image } | null, senderDisplayName: string, body: string, createdAt: string }` (`senderDisplayName` is `'Deleted User'` when `senderId === null`).
- `ConversationSummaryDto`: `{ id, type: 'DIRECT' | 'GROUP', name: string | null, displayName: string, myRole: 'MEMBER' | 'ADMIN', participantCount: number, participants: ConversationParticipantDto[], otherUser: { id, name, username, image } | null, lastMessage: { id, senderId, senderDisplayName, body, createdAt } | null, lastMessageAt: string | null, unreadCount: number, canSend: boolean, createdAt: string }`.

## 5. Edge Cases, Error Handling & Security
- **Strict Text-Only Enforcement:** `POST /api/conversations/[id]/messages` rejects non-`application/json` content types (e.g., `multipart/form-data`) with `415`, and `sendMessageSchema.strict()` rejects any unexpected keys (`attachments`, `files`, `image`, `mediaAssetIds`, etc.) with `400`.
- **Authorization Isolation:** Every conversation/message endpoint verifies participant membership server-side (`403` for non-participants). Group rename, add members, and remove member verify `role === 'ADMIN'` (`403` for non-admin `MEMBER`s). Socket room joins remain protected by `apps/realtime`'s PostgreSQL membership verifier (`P5-S1`).
- **Immediate Eviction on Kick & Leave:** Removing a group member or leaving a group publishes `rt:control:evict` post-commit so `apps/realtime` immediately evicts the target user's sockets from `conv:<id>` and stops future `message:new` / `typing:update` delivery without requiring page reload.
- **Concurrency Safety:**
  - Simultaneous 1-on-1 DM creation between the same pair resolves to one `conversations` row via `direct_pair_key` unique constraint.
  - Concurrent group member additions serialize on `SELECT ... FROM conversations WHERE id = :id FOR UPDATE` so the 50-member cap can never be bypassed.
  - Concurrent group leaves serialize on `FOR UPDATE` so sole-admin transfer (`joined_at ASC, user_id ASC`) and empty-group deletion never race or leave an admin-less group.
- **XSS & Data Leakage Protection:** Message text and group names are rendered strictly as escaped React text nodes (`whitespace-pre-wrap break-words`), never via `dangerouslySetInnerHTML`. All user objects use `PUBLIC_USER_COLUMNS` (never exposing `email`). All errors pass through `handleApiError` (sanitized JSON, zero stack traces or SQL details).
- **Graceful Realtime Degradation:** If `NEXT_PUBLIC_REALTIME_URL` is unset or `apps/realtime` is temporarily offline, messaging REST reads/writes continue working cleanly without client crashes, and Redis Pub/Sub publish failures are logged best-effort after PostgreSQL commit.
- **No Bell Notification Leakage:** Sending direct or group messages MUST NOT insert rows into `notifications` or publish `rt:events:notification`.

## 6. Acceptance Criteria
- [ ] **AC-1 (Real-Time Delivery):** Messages sent in 1-on-1 direct chats and group chats persist via `POST /api/conversations/[id]/messages`, publish `rt:events:message`, and appear in other participants' open browsers in real time without page refresh (with zero duplicates for the sender).
- [ ] **AC-2 (Canonical 1-on-1 DM Deduplication):** `POST /api/conversations/direct` rejects self-DM (`400`), returns `404` for nonexistent users, and atomically creates or returns a single canonical `direct_pair_key` conversation even under concurrent requests.
- [ ] **AC-3 (Non-Participant Isolation & Immediate Eviction):** Non-participants receive `HTTP 403` on conversation detail, message history, sending messages, marking read, and group management APIs; removing a group member publishes `rt:control:evict` so the kicked member is immediately evicted from live Socket.IO updates and blocked from further sends/reads.
- [ ] **AC-4 (Group Admin Controls & 50-Member Cap):** Only group `ADMIN`s can rename the group, add members, or remove members (non-admin `MEMBER`s receive `HTTP 403`). Group creation and `FOR UPDATE`-locked member additions strictly enforce the `<= 50` total member cap (including under concurrent requests).
- [ ] **AC-5 (Group Leave Auto-Transfer & Empty-Group Cleanup):** Leaving a group as the sole `ADMIN` atomically transfers `ADMIN` to the oldest remaining member (`joined_at ASC`); leaving as the last remaining member deletes the empty group conversation; `rt:control:evict` is published for the departing member.
- [ ] **AC-6 (Strict Text-Only & Length/Rate-Limit Enforcement):** `POST /api/conversations/[id]/messages` rejects file/attachment payloads (`400`/`415`), empty bodies (`400`), and messages exceeding `2,000` characters (`400`), enforces `RATE_LIMIT_POLICIES.messagesSend` (`429` + `Retry-After`), and never creates bell `notifications`.
- [ ] **AC-7 (Cursor-Paginated History & Deleted User Rendering):** Inbox (`GET /api/conversations`) and message history (`GET /api/conversations/[id]/messages`) use keyset cursor pagination without duplicates or skips; messages with `sender_id = NULL` render as `"Deleted User"`; `DIRECT` threads whose partner deleted their account remain readable as `"Deleted User"` while disabling new sends (`409`).
- [ ] **AC-8 (Unread Badges, Presence & Typing Indicators):** Per-conversation unread counts and the `AppShell` navigation unread messages badge accurately reflect `last_read_at`, update in real time on incoming messages, and clear when marked read (`POST /api/conversations/[id]/read`); online presence dots (Messenger + right-sidebar `Contacts` widget) and live typing indicators work in real time via `useRealtime()`.
- [ ] **AC-9 (Responsive Mobile/Desktop UI & Profile Entry):** `/messages` delivers a touch-friendly mobile list↔thread view (no horizontal overflow) and a desktop split-pane Messenger layout in Light & Dark modes, and `/u/[username]` provides a working `"Message"` button for authenticated viewers.
- [ ] **AC-10 (Automated Verification):** Unit, live PostgreSQL + Redis integration tests, and multi-browser Playwright E2E tests pass alongside `pnpm lint`, `pnpm typecheck`, and `pnpm build`.
