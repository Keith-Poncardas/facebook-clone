# Implementation Tasks: P5-S2 — Real-Time Text-Only Direct & Group Messaging

- [x] **Task 1: Create browser-safe messaging contracts and utilities (`apps/web/src/lib/messaging-types.ts`)**
  - Define DTO interfaces (`ConversationParticipantDto`, `MessageSenderDto`, `MessageDto`, `ConversationLastMessageDto`, `ConversationSummaryDto`, `PaginatedConversationsDto`, `PaginatedMessagesDto`, mutation result types), `DELETED_USER_DISPLAY_NAME`, `buildDirectPairKey`, `formatConversationDisplayName`, keyset cursor codecs for conversations and messages, and `UNREAD_MESSAGES_EVENT` / `dispatchUnreadMessagesCount`.
  - Add unit tests in `apps/web/src/lib/__tests__/messaging-types.test.ts`.

- [x] **Task 2: Implement the authoritative Drizzle messaging domain service (`apps/web/src/lib/messaging.ts`)**
  - Implement `getUnreadMessagesCount`, batched zero-N+1 `listConversations`, `getConversationDetail`, race-safe `createOrGetDirectConversation`, `createGroupConversation`, `renameGroupConversation`, `FOR UPDATE`-locked `addGroupMembers` (`<= 50` cap), `removeGroupMember` (+ post-commit `rt:control:evict`), `leaveGroupConversation` (oldest-member `ADMIN` auto-transfer, empty-group deletion, + post-commit `rt:control:evict`), cursor-paginated `listConversationMessages` (`"Deleted User"` for `sender_id = NULL`), `sendConversationMessage` (deleted-partner `409`, `lastMessageAt` + sender `lastReadAt`, post-commit `rt:events:message`, zero bell notifications), and `markConversationRead`.

- [x] **Task 3: Build testable Route Handler factories and all 12 messaging API routes (`apps/web/src/lib/messaging-route-handlers.ts` & `apps/web/src/app/api/conversations/**`)**
  - Implement injectable Route Handler factories enforcing `assertSameOrigin` (CSRF), `requireApiSession`, `RATE_LIMIT_POLICIES.messagesSend` (`429` + `Retry-After` + `X-RateLimit-*`), strict `application/json` `Content-Type` check (`415` on multipart/uploads), `sendMessageSchema.strict()` (`400` on attachment keys or `> 2,000` chars), `Cache-Control: no-store`, and `handleApiError`.
  - Wire thin App Router `route.ts` files for all 12 endpoints under `apps/web/src/app/api/conversations/`.
  - Add unit tests in `apps/web/src/lib/__tests__/messaging-route-handlers.test.ts`.

- [x] **Task 4: Upgrade `AppShell`, navigation prefetch, live Contacts widget, and Profile `"Message"` button**
  - Enable `prefetch: true` on `messages` in `apps/web/src/components/layout/nav-items.ts`.
  - Refactor `apps/web/src/components/layout/app-shell.tsx` into `<RealtimeProvider>` + `<AppShellInner>` for live `onMessageUnread` & `UNREAD_MESSAGES_EVENT` badge sync, add `layoutVariant?: 'default' | 'wide'`, and replace the right-sidebar placeholder with `apps/web/src/components/messaging/contacts-widget.tsx`.
  - Add the authenticated `"Message"` button to `apps/web/src/components/social/profile-social-panel.tsx`.
  - Pass server-computed `unreadMessagesCount` from `feed`, `friends`, `search`, `settings`, `u/[username]`, and `posts/[id]` pages into `AppShell`.

- [x] **Task 5: Build the responsive Messenger UI and `/messages` page (`apps/web/src/app/messages/page.tsx` & `apps/web/src/components/messaging/*`)**
  - Implement `conversation-list.tsx`, `chat-thread.tsx`, `new-direct-dialog.tsx`, `new-group-dialog.tsx`, `group-info-dialog.tsx`, and `messenger-view.tsx` supporting mobile list↔thread navigation and desktop split-pane layout in Light/Dark modes.
  - Wire `useRealtime()` for room join/leave, deduplicated `message:new`, `message:unread`, debounced typing emit/display, online presence dots, and immediate `conversation:evicted` lock/removal.
  - Ensure strict text-only composer (zero file inputs) and `"Deleted User"` fallback rendering.
  - Create authenticated SSR `apps/web/src/app/messages/page.tsx` (`robots: noindex, nofollow`, supporting `?c=<conversationId>`).

- [x] **Task 6: Add UI component tests, live PostgreSQL + Redis integration tests, and multi-browser Playwright E2E test**
  - Add Testing Library suites `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx` and `apps/web/src/components/messaging/__tests__/contacts-widget.test.tsx`.
  - Add live DB + Redis integration test suite `apps/web/src/lib/__tests__/messaging.integration.test.ts` covering all concurrency, authorization, cap, auto-transfer, empty-group deletion, eviction, cursor pagination, and text-only acceptance criteria.
  - Update `apps/web/playwright.config.ts` to run `apps/realtime` alongside `apps/web` (with `REALTIME_TOKEN_SECRET`) and add `apps/web/e2e/messaging.spec.ts` verifying real-time two-browser messaging, typing, unread badges, group management, and immediate kick eviction on desktop and mobile viewports.

- [x] **Task 7: Run full verification checks and confirm clean pass**
  - Run `atool verify P5-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm --filter @repo/web test:integration`, and `pnpm --filter @repo/web test:e2e -- e2e/messaging.spec.ts` and resolve any issues.
