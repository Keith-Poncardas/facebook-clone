---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-04T04:38:09Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Specification: FEAT-003 — Story Heart Reactions, Messenger Reply Snapshots & Notifications

## 1. Traceability
- **Roadmap Phase:** `PHASE-7` (`Stories (My Day), Chat Snapshots & Story Indicators`)
- **Specification ID:** `FEAT-003`
- **Batch Intake Origin:** `docs/changes/BATCH-001-stories-my-day.md` (approved `v2`, hash `f7821eb0`)
- **Depends On:**
  - `FEAT-001` (`IMPLEMENTED` — Stories Data Model, Cloudinary Upload Surface & Core Stories API)
  - `FEAT-002` (`IMPLEMENTED` — Story Tray, Creator (Image & 3-Style Text) & Slideshow Viewer UI)
- **Project Context References:** Sections `4.7`, `4.8`, `4.9`, `4.13`, `7.1`, `7.2`; `docs/database/architecture.md` Sections `2.2`, `2.5`, `2.6`, `2.7`, `4.1`, `4.2`; `ADR-005`, `ADR-007`, `ADR-009`
- **Tier:** Tier 2 — Large Cohesive Full-SDD (hands off to `/agentic-plan FEAT-003` after approval)

### Verbatim Raw Request (Relevant Excerpt from `BATCH-001`)
> **4. Story Reactions and Replies**
> Each story must have its own independent reactions and replies.
> - **Heart Reactions:** Users can react to a story using a heart. Users should be able to toggle their heart reaction on and off. The story author must receive a notification whenever someone reacts to their story. Prevent duplicate reactions from the same user on the same story.
> - **Story Replies:** Users should be able to reply directly to a story. A story reply must automatically create and send a message through the existing chat system. Do not create a separate messaging system for story replies. The resulting chat message should include a subtle story snapshot or preview referencing the original story. The recipient should be able to click that snapshot to open and view the original story, provided it is still accessible under the story's visibility rules.
>
> **5. Story Integration With Chat**
> - Display a subtle story snapshot or preview inside the chat message whenever someone replies to a story.
> - The story author should also be able to view the snapshot in the conversation.
> - Clicking the snapshot should redirect the user to the corresponding story in the story viewer.
> - If the original story has expired or is no longer accessible, display an appropriate expired or unavailable state instead of a broken preview.
> - The story preview should feel like a native part of the Messenger-like chat experience, not an unrelated attachment.
>
> **7. Notifications**
> - Generate notifications for: someone reacting to your story; someone replying to your story.
> - Notifications should identify the user who performed the action, reference the corresponding story, redirect to the appropriate story or conversation when clicked, and avoid duplicate notifications caused by repeated requests or retries.

### Context Impact Summary
- **Database (`packages/db`):** Zero new migrations required. All required tables, columns, foreign keys, constraints, and enum values were already provisioned in `FEAT-001` (`packages/db/drizzle/0002_stories_my_day.sql`):
  - `story_reactions` with composite PK `(story_id, user_id)` and `ON DELETE CASCADE`
  - `messages.has_story_snapshot` (`boolean NOT NULL DEFAULT false`) and `messages.story_id` (`uuid NULL`, FK → `stories.id`, `ON DELETE SET NULL`) with `CHECK (story_id IS NULL OR has_story_snapshot = true)`
  - `notifications.story_id` (`ON DELETE CASCADE`), `notifications.conversation_id` (`ON DELETE CASCADE`), `notifications.dedup_key` partial unique index, and `notification_type_enum` values `'STORY_HEART'` and `'STORY_REPLY'`
- **Shared Contracts (`packages/shared`):**
  - Add Zod request schemas (`replyToStorySchema` with trimmed text `1..2000` chars + optional `clientRequestId`) in `packages/shared/src/schemas/story.ts`.
  - Add rate-limit policies `storyHeartsToggle` (`stories:hearts`) and `storyRepliesSend` (`stories:replies`) in `packages/shared/src/server/rate-limiter.ts`.
  - Extend `realtimeMessagePayloadSchema`, `realtimeMessageUnreadEventSchema`, and `realtimeNotificationPayloadSchema` in `packages/shared/src/realtime.ts` with optional backward-compatible story snapshot & story/conversation reference fields (`storySnapshot`, `hasStorySnapshot`, `storyId`, `conversationId`, `storyExcerpt`).
- **Realtime Fan-Out (`apps/realtime`):**
  - Forward optional `storySnapshot` and `hasStorySnapshot` in `apps/realtime/src/pubsub-bridge.ts` (`message:new` already forwards `payload.message`; add fields to `message:unread` recovery payload as well).
- **Web Backend & Services (`apps/web/src/lib/` & `apps/web/src/app/api/stories/`):**
  - Extend `apps/web/src/lib/stories.ts`, `story-types.ts`, and `story-route-handlers.ts` with `toggleStoryHeart` (`POST /api/stories/[id]/heart`) and `replyToStory` (`POST /api/stories/[id]/reply`).
  - Extend `apps/web/src/lib/messaging.ts` and `messaging-types.ts` to batch-hydrate visibility- and expiry-aware `storySnapshot` DTOs on `MessageDto` (zero N+1), include `hasStorySnapshot` on `ConversationLastMessageDto`, and support story-reply message creation via existing 1-on-1 `DIRECT` conversation reuse (`direct_pair_key`) + `rt:events:message` publishing.
  - Extend `apps/web/src/lib/notifications.ts` and `notification-types.ts` so `createNotification`, `listNotifications`, and `realtimePayloadToNotificationDto` persist, hydrate, and deep-link `storyId` (`STORY_HEART` → `/stories/[storyId]`) and `conversationId` (`STORY_REPLY` → `/messages?c=[conversationId]`) with `dedup_key` protection.
- **Web UI (`apps/web/src/components/`):**
  - Wire non-author interactive footer (Heart toggle + Story Reply form with auto-pause on focus & `"Reply sent"` confirmation + heart count indicator for author) into `StoryViewer` (via its existing `renderFooter` slot) across both `StoryTray` and `StoryDeepLinkView`.
  - Render native Messenger Story Snapshot cards (available clickable thumbnail/gradient preview, `"Story expired"`, and `"Story unavailable"`) inside `ChatThread` message bubbles and subtle reply preview indicator in `ConversationList` + live `MessengerView` Socket.IO reconciliation.
  - Verify `NotificationsView` displays `STORY_HEART` (`"loved your story"`, linking to `/stories/[storyId]`) and `STORY_REPLY` (`"replied to your story"`, linking to `/messages?c=[conversationId]`) in both SSR/API hydration and live Socket.IO delivery.

---

## 2. Objective & Scope

### In Scope
1. **Per-Story Heart Reaction Toggle API & UI (`POST /api/stories/[id]/heart`):**
   - Authenticated non-authors toggle a Heart reaction on or off for any active accessible (`PUBLIC`, `expires_at > now()`) story.
   - Strict prevention of self-hearts (`403 Forbidden`) and duplicate hearts via PostgreSQL composite PK `(story_id, user_id)`.
   - Toggling Heart ON persists a deduplicated `STORY_HEART` notification (`dedup_key = 'STORY_HEART:<storyId>'`) and pushes it live over `rt:events:notification` to the story author, deep-linking to `/stories/[storyId]`.
   - `StoryViewer` non-author footer provides an accessible Heart toggle button with optimistic feedback and state synchronization across `StoryTray` and `StoryDeepLinkView`; story authors see their story's heart count alongside viewers count when `heartCount > 0`.
2. **Per-Story Direct Reply API & UI (`POST /api/stories/[id]/reply`):**
   - Authenticated non-authors reply with text (`1..2,000` chars) to any active accessible (`PUBLIC`, `expires_at > now()`) story.
   - Strict prevention of self-replies (`403 Forbidden`), unauthorized `PRIVATE` story replies (`403 Forbidden`), and expired story replies (`410 Gone`).
   - Reuses or atomically creates the 1-on-1 `DIRECT` conversation (`direct_pair_key`) between the replier and story author, persists the message in `messages` with `story_id = <storyId>` and `has_story_snapshot = true`, updates `conversations.last_message_at` and sender's `last_read_at`, and publishes `rt:events:message` carrying the active story snapshot preview (updating both Messages unread badges and open Messenger threads in real time).
   - Triggers a retry-safe `STORY_REPLY` bell notification (`story_id`, `conversation_id`, `dedup_key = 'STORY_REPLY:<messageId>'`) over `rt:events:notification` linking to `/messages?c=[conversationId]`, plus request-level idempotency (`clientRequestId`) so network retries or double-submits never create duplicate chat messages or duplicate notifications.
   - `StoryViewer` non-author footer provides an inline `"Reply to <name>..."` composer that pauses slideshow playback while focused/typing, submits the reply, shows subtle confirmation feedback (`"Reply sent"` with quick link to open conversation), and resumes cleanly when dismissed/blurred.
3. **Messenger Native Story Snapshot Integration & Fallback States:**
   - Batched zero-N+1 hydration of `storySnapshot` in `listConversationMessages` (and live propagation via `rt:events:message`).
   - Both the reply sender and the story author see a subtle, native Messenger-style Story Snapshot preview attached above/with their reply bubble in `ChatThread` (compact 9:16 mini-card showing the image thumbnail or text-story gradient preview + concise label such as `"Replied to your story"` / `"You replied to their story"`).
   - Clicking an active, permitted snapshot navigates to `/stories/[storyId]` (opening the story directly in the Slideshow Viewer).
   - Deterministic fallback states rendered cleanly without broken images or dead links:
     - **`"Story expired"`** when `has_story_snapshot = true`, the story row still exists and is authorized for the viewer, and `expires_at <= now()`.
     - **`"Story unavailable"`** when `has_story_snapshot = true` and `story_id IS NULL` (story was deleted or author deleted their account) OR the referenced story is `PRIVATE` and the viewer is not the author.
4. **Notification Hydration, Live Push & Deep-Linking:**
   - Extend `notifications` service, DTOs, and `RealtimeNotificationPayload` to carry `storyId`, `conversationId`, and optional concise excerpt (`storyExcerpt` / reply excerpt) so both initial page loads and live Socket.IO `notification:new` events render accurate copy and exact navigation targets (`/stories/[storyId]` and `/messages?c=[conversationId]`).
5. **Automated Verification:**
   - Unit tests (schemas, snapshot state resolution, notification href/dedup, UI reducers), component tests (`StoryViewer` heart/reply interactions, `ChatThread` available/expired/unavailable snapshots, `NotificationsView` live story notifications), and PostgreSQL integration tests (heart toggle idempotency & dedup, reply DM creation/reuse, retry idempotency, privacy & expiry enforcement, deleted-story & expired-story snapshot hydration).

### Out of Scope
- Reusable global `<Avatar />` Story Ring rollout across Messenger list/header, User Profiles, Feed/Posts/Comments, and Search/Discover (deferred to **`FEAT-004`**).
- Full Playwright desktop & mobile E2E regression suite covering all 16 Stories scenarios (deferred to **`FEAT-004`**).
- General file/image attachments in regular chat messages (permanently disallowed per Project Context Section 4.7; only native story-reply snapshot references are allowed).
- Emoji reactions other than Heart on stories (only single Heart toggle per `BATCH-001`).

---

## 3. Functional Requirements

### 3.1 Story Heart Reactions (`POST /api/stories/[id]/heart`)
1. **Authentication, CSRF & Rate Limiting:** Requires authenticated session (`401` if unauthenticated), same-origin CSRF check (`403`), UUID path validation (`400`), and Redis sliding-window rate limit (`storyHeartsToggle`: 120 req / 10 min, `failureMode: 'open'`).
2. **Authorization & Lifecycle Enforcement (Strict Order):**
   - Missing story → `404 Not Found`.
   - `story.visibility === 'PRIVATE' && story.authorId !== viewerId` → `403 Forbidden` (checked BEFORE expiry so private stories can never be probed).
   - `story.authorId === viewerId` → `403 Forbidden` (`"You cannot react to your own story."`).
   - `story.expiresAt <= now` → `410 Gone` (`"This story has expired."`).
3. **Atomic Toggle & Duplicate Prevention:**
   - Execute inside a PostgreSQL transaction: attempt `DELETE FROM story_reactions WHERE story_id = :storyId AND user_id = :viewerId RETURNING story_id`.
   - If a row was deleted → `hearted = false`.
   - Otherwise → `INSERT INTO story_reactions (story_id, user_id, created_at) VALUES (:storyId, :viewerId, :now) ON CONFLICT (story_id, user_id) DO NOTHING` → `hearted = true`.
   - Re-query `COUNT(*)` for `story_reactions WHERE story_id = :storyId` to return authoritative `heartCount`.
4. **Deduplicated Author Notification:**
   - Post-commit, when `hearted === true`, call `createNotificationSafely` with:
     - `type: 'STORY_HEART'`, `recipientId: story.authorId`, `actorId: viewerId`, `storyId: story.id`
     - `dedupKey = STORY_HEART:<storyId>` (enforced by PostgreSQL partial unique index `notifications_dedup_uidx` so toggling Heart off/on repeatedly never creates duplicate spam notifications).
   - Notification publishes live via `rt:events:notification` and deep-links to `/stories/<storyId>`.

### 3.2 Story Direct Replies (`POST /api/stories/[id]/reply`)
1. **Authentication, CSRF, Validation & Rate Limiting:**
   - Requires authenticated session (`401`), same-origin CSRF check (`403`), UUID path validation (`400`), Zod body validation (`body`: trimmed string `1..2,000` chars; optional `clientRequestId`: trimmed non-empty string `1..64` chars matching `/^[A-Za-z0-9_-]{1,64}$/`), and Redis rate limit (`storyRepliesSend`: 60 req / 60s, `failureMode: 'open'`).
   - Rejects unknown fields (`.strict()`) so general attachment/file payloads cannot be injected.
2. **Authorization & Lifecycle Enforcement (Strict Order):**
   - Missing story → `404 Not Found`.
   - `story.visibility === 'PRIVATE' && story.authorId !== viewerId` → `403 Forbidden` (checked BEFORE expiry).
   - `story.authorId === viewerId` → `403 Forbidden` (`"You cannot reply to your own story."`).
   - `story.expiresAt <= now` → `410 Gone` (`"This story has expired."`).
3. **Retry-Safe Request Idempotency:**
   - When `clientRequestId` is supplied, check Redis key `story:reply:idem:<viewerId>:<storyId>:<clientRequestId>` (TTL `120s`).
   - If a prior completed response exists for that key (matching a persisted message ID still belonging to `viewerId`), return `200 OK` with that exact `{ conversationId, message, createdConversation: false, deduplicated: true }` without inserting a second message or triggering a second notification.
   - Use an atomic Redis `SET ... NX EX 15` lock (when Redis is available) or fall back gracefully when Redis is unavailable so concurrent duplicate clicks cannot race to double-insert.
4. **Existing 1-on-1 DIRECT Chat Integration:**
   - Reuse the canonical `direct_pair_key` (`buildDirectPairKey(viewerId, story.authorId)`) inside a single PostgreSQL transaction to find or create the `DIRECT` conversation and ensure both `conversation_participants` rows exist (`ON CONFLICT DO NOTHING`).
   - Insert into `messages`: `conversationId`, `senderId: viewerId`, `body`, `hasStorySnapshot: true`, `storyId: story.id`, `createdAt: now`.
   - Update `conversations.lastMessageAt = now`, `conversations.updatedAt = now`, and sender's `conversation_participants.lastReadAt = now`.
5. **Dual Real-Time Delivery (Messenger + Bell Notification):**
   - **Messenger (`rt:events:message`):** Post-commit, publish `RealtimeMessageEvent` containing the hydrated active `storySnapshot` so both participants' open Messenger threads render the message + story snapshot live and the recipient's Messages unread badge increments immediately.
   - **Notification (`rt:events:notification`):** Post-commit, call `createNotificationSafely` with `type: 'STORY_REPLY'`, `recipientId: story.authorId`, `actorId: viewerId`, `storyId: story.id`, `conversationId`, `messageId: insertedMessage.id` (`dedupKey = STORY_REPLY:<messageId>`), and concise reply excerpt (`buildNotificationExcerpt(body)`). Notification deep-links to `/messages?c=<conversationId>`.

### 3.3 Messenger Story Snapshot Hydration & Display
1. **Batched Zero-N+1 Hydration (`listConversationMessages`):**
   - For every page of messages returned by `listConversationMessages`, collect all non-null `storyId` values where `hasStorySnapshot === true` and batch-load `stories` + `media_assets` + `users` (`PUBLIC_USER_COLUMNS`) in one parallel query batch.
   - Compute per-message `storySnapshot: MessageStorySnapshotDto | null` strictly on the server for the authenticated `viewerId`:
     - If `hasStorySnapshot === false` → `storySnapshot: null`.
     - If `hasStorySnapshot === true` and (`storyId === null` OR referenced story row does not exist OR (`story.visibility === 'PRIVATE' && story.authorId !== viewerId`)) → `{ status: 'unavailable', storyId: null, authorId: null, authorName: null, authorUsername: null, type: null, imageUrl: null, textContent: null, backgroundStyle: null, expiresAt: null }`.
     - Else if `story.expiresAt <= now` → `{ status: 'expired', storyId: story.id, authorId: story.authorId, authorName, authorUsername, type: null, imageUrl: null, textContent: null, backgroundStyle: null, expiresAt: story.expiresAt.toISOString() }` (never exposes expired `imageUrl` or `textContent`).
     - Else (active & authorized) → `{ status: 'available', storyId: story.id, authorId: story.authorId, authorName, authorUsername, type: story.type, imageUrl, textContent, backgroundStyle, expiresAt: story.expiresAt.toISOString() }`.
2. **Native Chat Bubble Presentation (`ChatThread`):**
   - When `msg.storySnapshot` is non-null, render a subtle, compact Messenger-native Story Snapshot block attached directly above the reply text bubble (aligned right for own replies, aligned left for received replies):
     - Context caption above snapshot:
       - If `isOwn` and `snapshot.authorName`: `"You replied to ${snapshot.authorName}'s story"` (or `"You replied to a story"` when author metadata is unavailable).
       - If `!isOwn`: `"Replied to your story"` when `snapshot.authorId === currentUserId`, else `"Replied to a story"`.
     - **`status === 'available'`:** Compact vertical 9:16 portrait preview card (`w-24 sm:w-28 aspect-[9/16]` rounded-xl with subtle border/shadow) wrapped in `<Link href="/stories/<storyId>" prefetch={false}>` showing either the story thumbnail (`<img>` with `object-cover` and graceful image-error fallback) or the matching `STORY_BACKGROUND_PRESETS` gradient with clamped white text (`line-clamp-4`), plus subtle hover ring/scale and accessible `aria-label` (`"Open story by <authorName>"`).
     - **`status === 'expired'`:** Non-clickable muted pill/compact card with subtle clock/history icon reading **`Story expired`**.
     - **`status === 'unavailable'`:** Non-clickable muted pill/compact card with subtle unavailable icon reading **`Story unavailable`**.
   - Story-reply messages are NEVER merged into the same visual bubble burst (`isSameSenderBurst`) as plain non-snapshot messages (each story reply shows its own snapshot cleanly).
3. **Conversation List Preview (`ConversationList` & `MessengerView`):**
   - Include `hasStorySnapshot?: boolean` on `ConversationLastMessageDto` (and `realtimeMessageUnreadEventSchema`) so inbox rows cleanly display `"You replied to a story: <body>"` or `"Replied to your story: <body>"` (or concise `"Replied to a story: <body>"`), updating live when `message:new` or `message:unread` arrives.

### 3.4 Story Viewer Interactive Footer (`StoryViewer`, `StoryTray`, `StoryDeepLinkView`)
1. **Non-Author Footer Controls:**
   - Rendered via `StoryViewer`'s `renderFooter` slot (or built-in default non-author footer wired through callbacks `onStoryHearted` / `onStoryReplied`) on both `/feed` (`StoryTray`) and `/stories/[id]` (`StoryDeepLinkView`).
   - Layout (responsive desktop & mobile, matching Facebook Stories bottom bar):
     - Pill text input (`placeholder="Reply to <authorFirstName>..."`, `maxLength={2000}`, translucent dark glass `bg-white/10 border-white/25 text-white placeholder:text-white/70`).
     - Focusing or typing in the reply input automatically pauses slideshow auto-advance (`setPaused(true)`), disables tap-zone click interception, and suppresses `Space` / arrow-key viewer shortcuts while typing; blurring with an empty input resumes playback cleanly.
     - Submit button (Send icon) appears/enables when trimmed text is non-empty; generates a per-attempt `clientRequestId` (reused on retry of the same failed submission, cleared on success) and calls `POST /api/stories/[id]/reply`.
     - On success: clears input, shows a subtle transient status pill (`"Reply sent"` + optional `"View chat"` link to `/messages?c=<conversationId>`), and resumes playback (unless user clicked `"View chat"` or manually paused).
     - On error (e.g. `410` expired, `403` unavailable, network error): displays concise inline error message without wiping the user's draft text.
     - Heart reaction button placed beside the reply pill: toggles filled rose heart (`viewerHasHearted`) vs outline white heart, optimistic UI with rollback on error, prevents overlapping double-requests per story, and updates `heartCount` & `viewerHasHearted` in parent `StoryTray` / `StoryDeepLinkView` state via pure reducer (`applyStoryHeartedToFeed`).
2. **Author Footer Enhancement:**
   - For `currentGroup.isOwn`, keep the `X viewers` button and display a subtle non-interactive heart count pill (e.g., `<Heart /> <heartCount>`) alongside it whenever `currentStory.heartCount > 0`.

### 3.5 Notifications Integration (`STORY_HEART` & `STORY_REPLY`)
1. **`createNotification` & `listNotifications`:**
   - Accept optional `storyId`, `conversationId`, `messageId`, and `replyExcerpt` on `CreateNotificationInput`.
   - Persist `story_id`, `conversation_id`, and computed `dedup_key` (`STORY_HEART:<storyId>` or `STORY_REPLY:<messageId>`).
   - Batch-hydrate `stories` in `listNotifications` so text stories can supply a concise `storyExcerpt` (respecting visibility: only shown when `story.visibility === 'PUBLIC' || story.authorId === viewerId`).
   - Populate `storyId`, `conversationId`, and `href` on `NotificationItemDto` and `RealtimeNotificationPayload`:
     - `STORY_HEART` → `href: '/stories/<storyId>'` (fallback `/u/<actorUsername>` if missing), action text `"loved your story"`.
     - `STORY_REPLY` → `href: '/messages?c=<conversationId>'` (fallback `/messages` if missing), action text `"replied to your story"`.
   - When a story is deleted (`ON DELETE CASCADE` on `notifications.story_id`), related story notifications cascade cleanly out of PostgreSQL.

---

## 4. Data & Interface Contracts

### 4.1 New REST API Endpoints
- **`POST /api/stories/[id]/heart`**
  - Request: empty body (CSRF same-origin + authenticated session).
  - Response `200 OK` (`Cache-Control: no-store`, rate-limit headers):
    ```ts
    export interface ToggleStoryHeartResponseDto {
      storyId: string;
      hearted: boolean;
      heartCount: number;
    }
    ```
  - Error Codes: `400` invalid UUID, `401` unauthenticated, `403` CSRF / self-heart / `PRIVATE` story owned by another user, `404` story not found, `410` story expired, `429` rate limit exceeded.

- **`POST /api/stories/[id]/reply`**
  - Request JSON (`.strict()`):
    ```ts
    export interface ReplyToStoryInput {
      body: string; // trimmed 1..2000 chars
      clientRequestId?: string; // optional ^[A-Za-z0-9_-]{1,64}$ for retry-safe idempotency
    }
    ```
  - Response `201 Created` (or `200 OK` when `deduplicated: true` on idempotent retry; `Cache-Control: no-store`, rate-limit headers):
    ```ts
    export interface ReplyToStoryResponseDto {
      conversationId: string;
      createdConversation: boolean;
      deduplicated: boolean;
      message: MessageDto; // includes hydrated active `storySnapshot`
    }
    ```
  - Error Codes: `400` invalid UUID / validation error / disallowed extra fields, `401` unauthenticated, `403` CSRF / self-reply / `PRIVATE` story owned by another user, `404` story not found, `410` story expired, `429` rate limit exceeded.

### 4.2 Extended Shared & Web DTO Contracts
- **`MessageStorySnapshotDto` (shared in `packages/shared/src/realtime.ts` & re-exported in `apps/web/src/lib/messaging-types.ts`):**
  ```ts
  export type MessageStorySnapshotStatus = 'available' | 'expired' | 'unavailable';

  export interface MessageStorySnapshotDto {
    status: MessageStorySnapshotStatus;
    storyId: string | null;
    authorId: string | null;
    authorName: string | null;
    authorUsername: string | null;
    type: StoryType | null;
    imageUrl: string | null;
    textContent: string | null;
    backgroundStyle: StoryBackground | null;
    expiresAt: string | null;
  }
  ```
- **`MessageDto` (`apps/web/src/lib/messaging-types.ts`):** Add `hasStorySnapshot: boolean` and `storySnapshot: MessageStorySnapshotDto | null`.
- **`ConversationLastMessageDto` (`apps/web/src/lib/messaging-types.ts`):** Add `hasStorySnapshot?: boolean`.
- **`RealtimeMessagePayload` & `RealtimeMessageUnreadEvent` (`packages/shared/src/realtime.ts`):** Add optional `hasStorySnapshot?: boolean` and `storySnapshot?: MessageStorySnapshotDto | null` (preserving full backward compatibility with existing plain text messages).
- **`NotificationItemDto` & `RealtimeNotificationPayload`:** Add `storyId: string | null`, `conversationId: string | null`, and optional `storyExcerpt?: string | null` (using `storyId`/`conversationId` in `buildNotificationHref`).

---

## 5. Edge Cases, Error Handling & Security
- **Privacy Before Expiry (Anti-Oracle):** Both `toggleStoryHeart` and `replyToStory` MUST verify `story.visibility === 'PRIVATE' && story.authorId !== viewerId` → `403 Forbidden` BEFORE checking `expiresAt <= now` (`410 Gone`). Likewise, `listConversationMessages` MUST return `status: 'unavailable'` (not `'expired'`, and with `storyId: null`, `imageUrl: null`, `textContent: null`) if a viewer is somehow not permitted to see a referenced `PRIVATE` story.
- **No Self-Reactions / No Self-Replies:** Enforced in both UI (non-author footer omitted on `currentGroup.isOwn`) and backend API (`403 Forbidden` when `story.authorId === viewerId`).
- **Concurrent Heart Toggle Safety:** Composite PK `(story_id, user_id)` + transactional delete-or-insert (`ON CONFLICT DO NOTHING`) guarantees zero duplicate reaction rows and accurate `heartCount` under concurrent double-clicks.
- **Duplicate Notification Prevention:**
  - `STORY_HEART`: `dedup_key = 'STORY_HEART:<storyId>'` paired with PostgreSQL partial unique index `notifications_dedup_uidx` ensures toggling Heart on → off → on never creates a second notification row or pushes a second `notification:new` alert.
  - `STORY_REPLY`: Client-supplied `clientRequestId` cached in Redis (`story:reply:idem:<viewerId>:<storyId>:<key>`, 120s TTL) prevents duplicate DM messages on retries, AND `dedup_key = 'STORY_REPLY:<messageId>'` ensures PostgreSQL never stores duplicate notifications for the same reply message.
- **Expired & Deleted Story Snapshots:**
  - Expired story (`expires_at <= now()`): row remains in `stories`; Messenger renders non-clickable `"Story expired"` and strips `imageUrl` / `textContent` on the backend.
  - Deleted story (manual delete by author or Hybrid Account Deletion): `messages.story_id` becomes `NULL` via `ON DELETE SET NULL` while `messages.has_story_snapshot` remains `true`; Messenger renders non-clickable `"Story unavailable"`.
  - Race condition where story expires *after* Messenger loaded the `'available'` snapshot and *before* the user clicks it: clicking `/stories/[storyId]` hits SSR `getStoryById`, receives `410 Gone`, and renders the clean `StoryStateCard variant="expired"` (`"Story expired"`).
- **Author Account Deletion / Missing Conversation Partner:** If the story author deleted their account concurrently before reply commit, `stories` cascade-deletes so the story lookup returns `404 Not Found` and no orphan DM is created.
- **XSS & Strict Payload Hygiene:** All reply bodies and story excerpts render via React text escaping; `replyToStorySchema` uses `.strict()` to reject injected attachment fields; `PUBLIC_USER_COLUMNS` prevents any private fields (e.g., `email`) from entering snapshots, messages, or notifications.
- **Redis Degradation:** Rate limits (`failureMode: 'open'`), idempotency cache, unread notification cache, and Pub/Sub publishing degrade gracefully on transient Redis outages without breaking committed PostgreSQL writes.

---

## 6. Acceptance Criteria
- [ ] **AC-1 (Heart Toggle & Duplicate Prevention):** Authenticated non-authors can toggle a Heart reaction on and off via `POST /api/stories/[id]/heart` and the `StoryViewer` UI; composite PK `(story_id, user_id)` prevents duplicate reactions, `heartCount` and `viewerHasHearted` stay accurate across viewer and tray state, and authors cannot heart their own stories (`403 Forbidden`).
- [ ] **AC-2 (Heart Notifications & Deduplication):** Hearting a story persists a `STORY_HEART` notification and delivers it in real time via `rt:events:notification` to the story author linking to `/stories/[storyId]`; repeatedly toggling Heart off and on does not generate duplicate notifications.
- [ ] **AC-3 (Story Reply → Existing 1-on-1 Chat & Retry Safety):** Non-authors can reply to an active accessible story via `POST /api/stories/[id]/reply` and the `StoryViewer` reply bar (which pauses playback while typing); the reply automatically creates or reuses the existing 1-on-1 `DIRECT` conversation (`direct_pair_key`), persists a message with `story_id` and `has_story_snapshot = true`, pushes live over `rt:events:message` (incrementing Messages unread badge and updating open Messenger threads), and is retry-safe via `clientRequestId` + `dedup_key = STORY_REPLY:<messageId>`.
- [ ] **AC-4 (Story Reply Notifications):** Replying to a story triggers a real-time `STORY_REPLY` bell notification identifying the actor and redirecting to `/messages?c=[conversationId]` when clicked (both from SSR/API load and live Socket.IO delivery), with zero duplicates on retries.
- [ ] **AC-5 (Clickable Messenger Story Snapshots):** Both the reply sender and the story author see a subtle, native Messenger story snapshot inside the chat message bubble (for both `IMAGE` and `TEXT` stories) and can click it to open the original story at `/stories/[storyId]` while the story remains active and permitted.
- [ ] **AC-6 (Deterministic Fallback States & Privacy Enforcement):** Expired stories (`expires_at <= now()`) render `"Story expired"` (stripping expired media/text on the backend), while deleted stories (`story_id IS NULL` with `has_story_snapshot = true`) and unauthorized `PRIVATE` stories render `"Story unavailable"` without broken previews; direct API attempts to heart or reply to another user's `PRIVATE` story return `403 Forbidden` (even if expired) and expired `PUBLIC` stories return `410 Gone`.
- [ ] **AC-7 (Responsive UX & Automated Verification):** Story Viewer heart/reply controls and Messenger story snapshots work cleanly on both desktop and mobile viewports in Light & Dark modes, and unit, component, and PostgreSQL integration tests plus `atool verify FEAT-003` (`test`, `lint`, `typecheck`, `build`) pass with zero errors.

---

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
