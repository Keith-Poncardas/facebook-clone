# Implementation Plan: FEAT-003 — Story Heart Reactions, Messenger Reply Snapshots & Notifications

## 1. Technical Approach

### Architectural Strategy & Module Boundaries
`FEAT-003` wires end-to-end Story Heart Reactions, Story Replies into the existing 1-on-1 Messenger system with native Story Snapshots, and real-time `STORY_HEART` / `STORY_REPLY` notifications across the existing monorepo boundaries (`packages/shared` → `apps/realtime` → `apps/web`), strictly following ADR-005 (unified write path in `apps/web` + thin `apps/realtime` fan-out), ADR-007 (notification `dedup_key`), and ADR-009 (Stories data model & snapshot fallback semantics).

1. **Shared Browser-Safe Contracts (`packages/shared`):**
   - Add `replyToStorySchema` (`.strict()`, trimmed `body` `1..2000` chars, optional `clientRequestId` matching `/^[A-Za-z0-9_-]{1,64}$/`) in `packages/shared/src/schemas/story.ts`.
   - Add `REDIS_KEYS.storyReplyIdempotency(userId, storyId, key)` and `REDIS_TTLS.STORY_REPLY_IDEM_SECONDS = 120` in `packages/shared/src/redis-keys.ts`.
   - Add `RATE_LIMIT_POLICIES.storyHeartsToggle` (`stories:hearts`, 120 / 10m, fail-open) and `RATE_LIMIT_POLICIES.storyRepliesSend` (`stories:replies`, 60 / 60s, fail-open) in `packages/shared/src/server/rate-limiter.ts`.
   - Define `messageStorySnapshotSchema` (`status: 'available' | 'expired' | 'unavailable'`, nullable story/author/media/text/background/expiresAt fields) in `packages/shared/src/realtime.ts`, adding optional `hasStorySnapshot?: boolean` and `storySnapshot?: MessageStorySnapshotDto | null` to `realtimeMessagePayloadSchema` and `realtimeMessageUnreadEventSchema`, plus optional `storyId?: string | null`, `conversationId?: string | null`, and `storyExcerpt?: string | null` to `realtimeNotificationPayloadSchema`. All new realtime fields are optional so existing clients/messages stay 100% backward-compatible.

2. **Thin Realtime Fan-Out (`apps/realtime`):**
   - Update `apps/realtime/src/pubsub-bridge.ts` so `SOCKET_EVENTS.MESSAGE_UNREAD` forwards `hasStorySnapshot` and `storySnapshot` alongside `body` (while `SOCKET_EVENTS.MESSAGE_NEW` already forwards `payload.message` intact and `SOCKET_EVENTS.NOTIFICATION_NEW` forwards `payload` intact).

3. **Notifications Service & Deep-Linking (`apps/web/src/lib/notifications.ts` & `notification-types.ts`):**
   - Extend `CreateNotificationInput` with `storyId?: string | null`, `conversationId?: string | null`, `messageId?: string | null`, and `storyExcerpt?: string | null`.
   - Pass `storyId`, `messageId` into `buildNotificationDedupKey` (`STORY_HEART:<storyId>`, `STORY_REPLY:<messageId>`) and persist `storyId` & `conversationId` in `notifications`.
   - Extend `NotificationItemDto` with `storyId: string | null`, `conversationId: string | null`, and `storyExcerpt: string | null`.
   - Batch-hydrate referenced `stories` in `listNotifications` (respecting `story.visibility === 'PUBLIC' || story.authorId === viewerId` so private text stories never leak excerpts) and wire `storyId` + `conversationId` into `buildNotificationHref` in both `createNotification`, `listNotifications`, and `realtimePayloadToNotificationDto`:
     - `STORY_HEART` → `/stories/<storyId>`
     - `STORY_REPLY` → `/messages?c=<conversationId>`
   - Update `NotificationsView` excerpt lookup (`item.commentExcerpt ?? item.postExcerpt ?? item.storyExcerpt`) so story reply excerpts / text story previews display cleanly without layout clutter.

4. **Messaging Story Snapshot Hydration (`apps/web/src/lib/messaging.ts` & `messaging-types.ts`):**
   - Re-export `MessageStorySnapshotDto` from `@repo/shared` in `messaging-types.ts`; add `hasStorySnapshot: boolean` and `storySnapshot: MessageStorySnapshotDto | null` to `MessageDto`, and `hasStorySnapshot?: boolean` to `ConversationLastMessageDto`.
   - Add a pure, batched helper `hydrateMessageStorySnapshots(db, viewerId, rows, now)` called by `listConversationMessages` (zero N+1 queries):
     - Collects distinct non-null `storyId`s where `hasStorySnapshot === true`.
     - Batch-fetches `stories`, `mediaAssets` (for `IMAGE`), and `users` (`PUBLIC_USER_COLUMNS`).
     - Resolves each snapshot strictly in security-first order:
       1. `hasStorySnapshot === false` → `null`
       2. `storyId === null` OR missing row OR (`story.visibility === 'PRIVATE' && story.authorId !== viewerId`) → `status: 'unavailable'` (all content/storyId nulled)
       3. `story.expiresAt <= now` → `status: 'expired'` (media/text stripped; `storyId`, `authorId`, `authorName`, `authorUsername`, `expiresAt` retained for non-clickable context label)
       4. Otherwise → `status: 'available'` (full preview fields: `type`, `imageUrl`, `textContent`, `backgroundStyle`, `expiresAt`).
   - Update `hydrateConversations` (`lastMessage`) to select `messages.hasStorySnapshot` so `ConversationList` can show concise story-reply context in the sidebar.
   - Ensure `sendConversationMessage` returns `hasStorySnapshot: false, storySnapshot: null` for normal text messages.

5. **Stories Heart & Reply Domain Service + API Routes (`apps/web/src/lib/stories.ts`, `story-route-handlers.ts`, `app/api/stories/[id]/{heart,reply}/route.ts`):**
   - Extend `StoryServiceDeps` with optional `redis?: StoryRedisLike | null`, `publishMessage`, and `createNotification` callbacks for deterministic DI in unit/integration tests.
   - **`toggleStoryHeart(deps, viewerId, rawStoryId)`:**
     - Fetches story row → `404` if missing → `403` if `PRIVATE && authorId !== viewerId` (BEFORE expiry check!) → `403` if `authorId === viewerId` (`"You cannot react to your own story."`) → `410` if `expiresAt <= now`.
     - Inside transaction: attempts `DELETE FROM story_reactions WHERE story_id = :id AND user_id = :viewerId RETURNING story_id`; if 0 rows deleted, inserts with `onConflictDoNothing()`. Counts `story_reactions` for `heartCount`.
     - Post-commit: if `hearted === true`, calls `createNotificationSafely` (`type: 'STORY_HEART'`, `recipientId: story.authorId`, `actorId: viewerId`, `storyId: story.id`).
   - **`replyToStory(deps, sender, rawStoryId, rawInput)`:**
     - Validates `replyToStorySchema` (`.strict()`).
     - Fetches story + author (`PUBLIC_USER_COLUMNS`) + optional `mediaAssets` → `404` if missing → `403` if `PRIVATE && authorId !== sender.id` (BEFORE expiry check!) → `403` if `authorId === sender.id` (`"You cannot reply to your own story."`) → `410` if `expiresAt <= now`.
     - If `clientRequestId` is provided and Redis is available: checks `story:reply:idem:<sender.id>:<story.id>:<clientRequestId>`. If a cached `messageId` exists and still belongs to `sender.id` in PostgreSQL, returns the hydrated `{ conversationId, createdConversation: false, deduplicated: true, message }` (`200 OK`) without re-inserting or re-notifying. Uses a short `SET NX EX 15` lock around creation when Redis is available to serialize simultaneous duplicate submissions.
     - Inside a single PostgreSQL transaction: finds/creates the 1-on-1 `DIRECT` conversation via canonical `direct_pair_key = buildDirectPairKey(sender.id, story.authorId)` + ensures both `conversation_participants` rows exist (`onConflictDoNothing()`), inserts into `messages` with `hasStorySnapshot: true` and `storyId: story.id`, updates `conversations.lastMessageAt` / `updatedAt`, and updates sender's `conversation_participants.lastReadAt`.
     - Post-commit:
       1. Stores idempotency record in Redis (TTL `120s`, best-effort) if `clientRequestId` was passed.
       2. Builds hydrated `'available'` `MessageStorySnapshotDto` and publishes `rt:events:message` (`recipientUserIds: [sender.id, story.authorId]`) so both participants' Messenger threads and unread badges update in real time.
       3. Calls `createNotificationSafely` (`type: 'STORY_REPLY'`, `recipientId: story.authorId`, `actorId: sender.id`, `storyId: story.id`, `conversationId`, `messageId: insertedMessage.id`, `storyExcerpt: buildNotificationExcerpt(body)`).
   - Add Next.js route handlers `apps/web/src/app/api/stories/[id]/heart/route.ts` and `apps/web/src/app/api/stories/[id]/reply/route.ts` wired through `createStoryHeartPostHandler` and `createStoryReplyPostHandler` in `story-route-handlers.ts` (CSRF + Better Auth + rate limiter + `Cache-Control: no-store`).

6. **UI Components (React 19 Compiler Clean — Zero Sync `setState` in Effects):**
   - **Story Viewer Non-Author Footer (`apps/web/src/components/stories/story-interaction-footer.tsx`):**
     - Clean dedicated client component mounted in `StoryViewer`'s `renderFooter` slot (with default wiring from `StoryTray` and `StoryDeepLinkView`).
     - Features:
       - Reply form pill (`placeholder="Reply to <authorFirstName>..."`, `maxLength={2000}`, translucent dark styling matching the 9:16 dark viewer canvas) + Send button.
       - Focusing or holding non-empty draft pauses playback via `setPaused(true)` and stops propagation of `Space` / arrow / Escape keys while typing (Escape blurs/closes draft cleanly).
       - Generates a `clientRequestId` per reply attempt (reused on retry if a transient network error occurs; regenerated after success).
       - On success: resets draft, displays subtle `"Reply sent"` confirmation with `"View chat"` link to `/messages?c=<conversationId>` (auto-clears after 4s via cleanup-safe timeout), and resumes playback.
       - Heart button beside the input: toggles rose filled heart vs white outline heart with optimistic state + rollback on error + in-flight per-story guard, notifying parent via `onStoryHearted(storyId, authorId, hearted, heartCount)`.
     - Update `story-viewer.tsx`:
       - When `isInputFocused` or `renderFooter` pauses playback, disable tap-zone overlay or stop pointer propagation on footer (already `onPointerDown` stopped; also guard keyboard shortcuts when `event.target` is an `INPUT`/`TEXTAREA`).
       - For own stories (`currentGroup.isOwn`), show a compact subtle heart counter (`<Heart /> <heartCount>`) alongside the `X viewers` trigger when `currentStory.heartCount > 0`.
     - Add `applyStoryHeartedToFeed` pure reducer in `story-preset-utils.ts` and wire it in `story-tray.tsx` & `story-deep-link-view.tsx`.
   - **Messenger Story Snapshot (`apps/web/src/components/messaging/story-snapshot-card.tsx` + `chat-thread.tsx` + `conversation-list.tsx` + `messenger-view.tsx`):**
     - Create `StorySnapshotCard` component rendering inside `ChatThread` directly above the reply bubble:
       - Context label (`"You replied to <name>'s story"` / `"Replied to your story"` / `"Replied to a story"`).
       - `'available'`: clickable `<Link href="/stories/<storyId>" prefetch={false}>` compact 9:16 card (`w-24 sm:w-28 aspect-[9/16]`, rounded-xl, `border border-border/60`, subtle shadow & hover scale) displaying the image thumbnail (`object-cover` with broken-image fallback) or matching `STORY_BACKGROUND_PRESETS` gradient with clamped white text.
       - `'expired'`: non-clickable muted pill card (`Clock` icon + **`Story expired`**).
       - `'unavailable'`: non-clickable muted pill card (`EyeOff` / `Ban` icon + **`Story unavailable`**).
     - Update `isSameSenderBurst` in `chat-thread.tsx` so story-reply messages (`hasStorySnapshot`) start a fresh visual group rather than merging into plain text bursts.
     - Update `realtimePayloadToMessageDto` and `unreadEventToMessageDto` in `messenger-view.tsx` to preserve `hasStorySnapshot` and `storySnapshot` for instant live rendering without refresh.
     - Update `conversation-list.tsx` to render concise `"You replied to a story: <body>"` / `"Replied to a story: <body>"` preview text when `conv.lastMessage?.hasStorySnapshot` is true.

---

## 2. Planned File Changes

### Create
- `apps/web/src/app/api/stories/[id]/heart/route.ts` — Thin Next.js route exporting `POST` via `createStoryHeartPostHandler`.
- `apps/web/src/app/api/stories/[id]/reply/route.ts` — Thin Next.js route exporting `POST` via `createStoryReplyPostHandler`.
- `apps/web/src/components/stories/story-interaction-footer.tsx` — Non-author `StoryViewer` bottom bar with Heart toggle button, auto-pausing Story Reply composer, retry-safe `clientRequestId`, and `"Reply sent"` feedback.
- `apps/web/src/components/messaging/story-snapshot-card.tsx` — Native Messenger compact Story Snapshot card (`available` clickable `/stories/[id]` preview, `expired` `"Story expired"` pill, `unavailable` `"Story unavailable"` pill).

### Modify
- `packages/shared/src/schemas/story.ts` — Add `replyToStorySchema`, `ReplyToStoryInput`, and `CLIENT_REQUEST_ID_REGEX`.
- `packages/shared/src/schemas/index.ts` — Export `replyToStorySchema` and `ReplyToStoryInput` (via existing `export * from './story.js'`, verify re-exports).
- `packages/shared/src/redis-keys.ts` — Add `REDIS_KEYS.storyReplyIdempotency` and `REDIS_TTLS.STORY_REPLY_IDEM_SECONDS`.
- `packages/shared/src/server/rate-limiter.ts` — Add `storyHeartsToggle` and `storyRepliesSend` policies.
- `packages/shared/src/realtime.ts` & `packages/shared/src/index.ts` — Add `messageStorySnapshotSchema` / `MessageStorySnapshotDto` / `MessageStorySnapshotStatus`; add optional `hasStorySnapshot` + `storySnapshot` to `realtimeMessagePayloadSchema` & `realtimeMessageUnreadEventSchema`; add optional `storyId` + `conversationId` + `storyExcerpt` to `realtimeNotificationPayloadSchema`.
- `apps/realtime/src/pubsub-bridge.ts` — Forward optional `hasStorySnapshot` and `storySnapshot` in `SOCKET_EVENTS.MESSAGE_UNREAD` payload.
- `apps/web/src/lib/story-types.ts` — Add `ToggleStoryHeartResponseDto` and `ReplyToStoryResponseDto`.
- `apps/web/src/lib/messaging-types.ts` — Re-export `MessageStorySnapshotDto`, add `hasStorySnapshot` & `storySnapshot` to `MessageDto`, and add `hasStorySnapshot?: boolean` to `ConversationLastMessageDto`.
- `apps/web/src/lib/notification-types.ts` — Add `storyId`, `conversationId`, `storyExcerpt` to `NotificationItemDto`; wire `storyId`, `conversationId`, `storyExcerpt` in `realtimePayloadToNotificationDto`.
- `apps/web/src/lib/notifications.ts` — Extend `CreateNotificationInput`, persist `storyId` & `conversationId`, pass `storyId` & `messageId` to `buildNotificationDedupKey`, batch-hydrate accessible story excerpts in `listNotifications`, and pass `storyId`/`conversationId` to `buildNotificationHref` and `RealtimeNotificationEvent`.
- `apps/web/src/lib/messaging.ts` — Batch-hydrate `storySnapshot` in `listConversationMessages` (zero N+1, strict privacy & expiry rules), include `hasStorySnapshot` in `hydrateConversations` last message, and return `hasStorySnapshot: false, storySnapshot: null` in `sendConversationMessage`.
- `apps/web/src/lib/stories.ts` — Implement `toggleStoryHeart` and `replyToStory` with privacy-before-expiry checks, self-action blocking, retry-safe Redis idempotency, 1-on-1 DM creation/reuse, `rt:events:message` publishing, and `STORY_HEART` / `STORY_REPLY` notification creation.
- `apps/web/src/lib/story-route-handlers.ts` — Add `createStoryHeartPostHandler` and `createStoryReplyPostHandler`.
- `apps/web/src/components/stories/story-preset-utils.ts` — Add `applyStoryHeartedToFeed` pure state reducer.
- `apps/web/src/components/stories/story-viewer.tsx` — Ignore keyboard viewer shortcuts (`Space`/arrows) when focus is inside an `<input>`/`<textarea>`; display subtle heart count pill alongside author's viewer count when `heartCount > 0`.
- `apps/web/src/components/stories/story-tray.tsx` — Wire `StoryInteractionFooter` into `StoryViewer`'s `renderFooter` and sync `heartCount`/`viewerHasHearted` via `applyStoryHeartedToFeed`.
- `apps/web/src/components/stories/story-deep-link-view.tsx` — Wire `StoryInteractionFooter` into `StoryViewer`'s `renderFooter` and sync `heartCount`/`viewerHasHearted` in deep-link state.
- `apps/web/src/components/messaging/chat-thread.tsx` — Render `StorySnapshotCard` above story-reply message bubbles and prevent burst-merging story replies with plain messages.
- `apps/web/src/components/messaging/conversation-list.tsx` — Display subtle story-reply prefix in sidebar preview when `lastMessage.hasStorySnapshot` is true.
- `apps/web/src/components/messaging/messenger-view.tsx` — Preserve `hasStorySnapshot` & `storySnapshot` in `realtimePayloadToMessageDto`, `unreadEventToMessageDto`, and `lastMessage` updates.
- `apps/web/src/components/notifications/notifications-view.tsx` — Render `item.storyExcerpt` fallback in notification item excerpt line when present.

### Test Files to Update / Extend
- `packages/shared/src/__tests__/story-schemas.test.ts` — Unit tests for `replyToStorySchema`, strict unknown-field rejection, and extended realtime schemas.
- `apps/realtime/src/__tests__/` — Verify `pubsub-bridge` forwards `storySnapshot` & `hasStorySnapshot` on `message:new` / `message:unread` and `storyId` / `conversationId` on `notification:new`.
- `apps/web/src/lib/__tests__/notifications.test.ts` — Unit tests for `STORY_HEART` (`/stories/[id]`), `STORY_REPLY` (`/messages?c=[id]`), `dedup_key`, and `realtimePayloadToNotificationDto`.
- `apps/web/src/__tests__/story-route-handlers.test.ts` — Unit tests for `POST /api/stories/[id]/heart` and `POST /api/stories/[id]/reply` (auth, CSRF, rate limits, Zod validation, `403`/`404`/`410`/`200`/`201`).
- `apps/web/src/__tests__/stories.integration.test.ts` — PostgreSQL integration tests for `toggleStoryHeart` (toggle on/off, PK duplicate safety, self-heart `403`, private `403`, expired `410`, deduplicated `STORY_HEART` notification) and `replyToStory` (DM creation & reuse, `messages.story_id` + `has_story_snapshot`, retry idempotency, `STORY_REPLY` notification, privacy/expiry checks, `listConversationMessages` batched snapshot hydration for `available`, `expired`, deleted `unavailable`, and private `unavailable`).
- `apps/web/src/components/stories/__tests__/stories-ui.test.tsx` — Component tests for `StoryInteractionFooter` inside `StoryViewer` (heart toggle + optimistic update, reply input pauses playback, submits with `clientRequestId`, renders `"Reply sent"` + `"View chat"`, author sees heart count and no reply bar).
- `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx` — Component tests for `ChatThread` & `MessengerView` rendering `available` clickable `/stories/[id]` image & text snapshots, `expired` `"Story expired"` fallback, `unavailable` `"Story unavailable"` fallback, live Socket.IO `message:new` snapshot rendering, and sidebar story-reply preview.

---

## 3. Data & Migration Plan
- **None.** All required PostgreSQL schema objects (`story_reactions`, `messages.story_id`, `messages.has_story_snapshot`, `messages_story_snapshot_check`, `notifications.story_id`, `notifications.conversation_id`, `notification_type_enum` values `'STORY_HEART'` and `'STORY_REPLY'`, and partial unique `notifications_dedup_uidx`) were already created and migrated in `FEAT-001` (`packages/db/drizzle/0002_stories_my_day.sql`).

---

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Coverage |
|---|---|
| **AC-1 (Heart Toggle & Duplicate Prevention)** | `stories.integration.test.ts` (toggle ON → OFF → ON, composite PK safety, accurate `heartCount`, self-heart `403`), `story-route-handlers.test.ts`, and `stories-ui.test.tsx` (optimistic toggle & tray/viewer state sync). |
| **AC-2 (Heart Notifications & Deduplication)** | `stories.integration.test.ts` (verifies `STORY_HEART` row + `dedup_key = STORY_HEART:<id>` + `rt:events:notification` payload, and zero duplicates after repeated heart/unheart/heart) + `notifications.test.ts` (verifies `/stories/[storyId]` link). |
| **AC-3 (Story Reply → Existing DM & Retry Safety)** | `stories.integration.test.ts` (creates 1-on-1 DM on first reply, reuses same `conversationId` on second reply, persists `story_id` + `has_story_snapshot = true`, publishes `rt:events:message` with `storySnapshot`, deduplicates repeated `clientRequestId` retries without creating duplicate messages) + `stories-ui.test.tsx` (focus pauses slideshow, submit sends `POST /api/stories/[id]/reply` and displays `"Reply sent"`). |
| **AC-4 (Story Reply Notifications)** | `stories.integration.test.ts` (verifies `STORY_REPLY` row with `story_id`, `conversation_id`, `dedup_key = STORY_REPLY:<messageId>`, live push, and zero duplicates on retries) + `notifications.test.ts` (`realtimePayloadToNotificationDto` produces `/messages?c=[conversationId]`). |
| **AC-5 (Clickable Messenger Story Snapshots)** | `stories.integration.test.ts` (`listConversationMessages` hydrates `status: 'available'` for both reply sender and story author on `IMAGE` & `TEXT` stories) + `messenger-view.test.tsx` (both participants see native snapshot linking to `/stories/[storyId]`, including live `message:new` arrival). |
| **AC-6 (Deterministic Fallbacks & Privacy Enforcement)** | `stories.integration.test.ts` (expired story → `status: 'expired'` with media/text stripped; deleted story `story_id IS NULL` → `status: 'unavailable'`; `PRIVATE` story viewed by non-author → `status: 'unavailable'`; direct API heart/reply on other user's `PRIVATE` story → `403` even when expired; expired `PUBLIC` story → `410`) + `messenger-view.test.tsx` (`"Story expired"` & `"Story unavailable"` non-clickable UI states). |
| **AC-7 (Responsive UX & Automated Checks)** | Full `atool verify FEAT-003 --json` running `pnpm test` (including `packages/shared`, `packages/db`, `apps/realtime`, `apps/web` unit/component/integration), `pnpm lint` (0 errors/warnings, React 19 Compiler clean), `pnpm typecheck`, and `pnpm build`. |
