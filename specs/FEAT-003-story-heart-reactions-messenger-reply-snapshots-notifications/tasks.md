# Implementation Tasks: FEAT-003 — Story Heart Reactions, Messenger Reply Snapshots & Notifications

- [x] **Task 1: Shared Schemas, Redis Keys, Rate Limits & Realtime Contracts (`packages/shared` + `apps/realtime`)**
  - Add `replyToStorySchema` (`.strict()`, trimmed `body` `1..2000`, optional `clientRequestId`) in `packages/shared/src/schemas/story.ts`.
  - Add `REDIS_KEYS.storyReplyIdempotency` and `REDIS_TTLS.STORY_REPLY_IDEM_SECONDS` in `packages/shared/src/redis-keys.ts`.
  - Add `RATE_LIMIT_POLICIES.storyHeartsToggle` and `RATE_LIMIT_POLICIES.storyRepliesSend` in `packages/shared/src/server/rate-limiter.ts`.
  - Add `messageStorySnapshotSchema` / `MessageStorySnapshotDto` and optional story snapshot / story notification fields in `packages/shared/src/realtime.ts` & `packages/shared/src/index.ts`.
  - Update `apps/realtime/src/pubsub-bridge.ts` to forward optional `hasStorySnapshot` & `storySnapshot` on `message:unread`.

- [x] **Task 2: Notifications Hydration, Deduplication & Deep-Linking (`apps/web`)**
  - Extend `NotificationItemDto` and `realtimePayloadToNotificationDto` in `apps/web/src/lib/notification-types.ts` with `storyId`, `conversationId`, and `storyExcerpt`, passing `storyId`/`conversationId` to `buildNotificationHref`.
  - Extend `createNotification` and `listNotifications` in `apps/web/src/lib/notifications.ts` to persist `storyId` & `conversationId`, compute `STORY_HEART:<storyId>` and `STORY_REPLY:<messageId>` dedup keys, batch-hydrate accessible story excerpts, and emit `storyId`/`conversationId` in `RealtimeNotificationEvent`.
  - Update `apps/web/src/components/notifications/notifications-view.tsx` to display `item.storyExcerpt` when present.

- [x] **Task 3: Messenger Story Snapshot Hydration (`apps/web/src/lib/messaging*.ts`)**
  - Extend `MessageDto` (`hasStorySnapshot`, `storySnapshot`) and `ConversationLastMessageDto` (`hasStorySnapshot?`) in `apps/web/src/lib/messaging-types.ts`.
  - Implement batched zero-N+1 `hydrateMessageStorySnapshots` in `apps/web/src/lib/messaging.ts` enforcing strict privacy (`PRIVATE` non-author → `'unavailable'`), expiry (`expires_at <= now()` → `'expired'` with media/text stripped), deleted (`story_id IS NULL` → `'unavailable'`), and active (`'available'`).
  - Include `hasStorySnapshot` in `hydrateConversations` last message and default `hasStorySnapshot: false, storySnapshot: null` in `sendConversationMessage`.

- [x] **Task 4: Story Heart & Story Reply Service + API Route Handlers (`apps/web`)**
  - Add `ToggleStoryHeartResponseDto` and `ReplyToStoryResponseDto` to `apps/web/src/lib/story-types.ts`.
  - Implement `toggleStoryHeart` and `replyToStory` in `apps/web/src/lib/stories.ts` (privacy-before-expiry checks, non-self guards, atomic heart toggle, Redis `clientRequestId` retry idempotency, transactional 1-on-1 DM reuse/creation, `rt:events:message` publish with active `storySnapshot`, and `STORY_HEART`/`STORY_REPLY` notifications).
  - Add `createStoryHeartPostHandler` and `createStoryReplyPostHandler` in `apps/web/src/lib/story-route-handlers.ts`, and create `apps/web/src/app/api/stories/[id]/heart/route.ts` and `apps/web/src/app/api/stories/[id]/reply/route.ts`.

- [x] **Task 5: Story Viewer Heart & Reply Footer UI (`apps/web/src/components/stories/`)**
  - Add `applyStoryHeartedToFeed` pure reducer to `apps/web/src/components/stories/story-preset-utils.ts`.
  - Create `apps/web/src/components/stories/story-interaction-footer.tsx` with Heart toggle (optimistic UI + rollback) and Reply composer (auto-pauses slideshow on focus/typing, sends `clientRequestId`, renders `"Reply sent"` + `"View chat"` link).
  - Update `story-viewer.tsx` (guard keyboard shortcuts while typing in input/textarea; show subtle heart count badge for own stories when `heartCount > 0`), `story-tray.tsx`, and `story-deep-link-view.tsx` to mount `StoryInteractionFooter` and sync heart state.

- [x] **Task 6: Native Messenger Story Snapshot UI (`apps/web/src/components/messaging/`)**
  - Create `apps/web/src/components/messaging/story-snapshot-card.tsx` rendering compact 9:16 clickable `/stories/[id]` previews (`IMAGE` thumbnail or `TEXT` gradient preset) when `available`, and clean non-clickable `"Story expired"` / `"Story unavailable"` states otherwise.
  - Integrate `StorySnapshotCard` into `chat-thread.tsx` (preventing burst-merging with plain messages), add subtle story-reply preview prefix in `conversation-list.tsx`, and preserve snapshot fields on live `message:new` / `message:unread` events in `messenger-view.tsx`.

- [x] **Task 7: Automated Unit, Component & PostgreSQL Integration Tests**
  - Extend `packages/shared/src/__tests__/story-schemas.test.ts` and `apps/realtime` pubsub-bridge tests.
  - Extend `apps/web/src/lib/__tests__/notifications.test.ts` and `apps/web/src/__tests__/story-route-handlers.test.ts`.
  - Add PostgreSQL integration tests in `apps/web/src/__tests__/stories.integration.test.ts` covering heart toggle/dedup, story reply DM creation/reuse/retry idempotency, privacy/expiry enforcement, and Messenger snapshot hydration (`available`, `expired`, deleted `unavailable`, private `unavailable`).
  - Add component tests in `apps/web/src/components/stories/__tests__/stories-ui.test.tsx` and `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx`.

- [x] **Task 8: Verification & Build Gate (`atool verify FEAT-003`)**
  - Run `atool verify FEAT-003 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) and fix any issues until all checks pass cleanly with zero warnings or errors.
