# Verification Report: FEAT-003 — Story Heart Reactions, Messenger Reply Snapshots & Notifications

## 1. Acceptance Criteria Audit

- [x] **AC-1 (Heart Toggle & Duplicate Prevention):** Authenticated non-authors toggle Heart reactions on and off via `POST /api/stories/[id]/heart` and `StoryViewer`'s `StoryInteractionFooter`; PostgreSQL composite PK `(story_id, user_id)` prevents duplicates, `heartCount` & `viewerHasHearted` synchronize across `StoryViewer`, `StoryTray`, and `StoryDeepLinkView`, and self-hearts are blocked with `403 Forbidden`.
  - *Evidence:* `apps/web/src/lib/stories.ts` (`toggleStoryHeart`), `apps/web/src/lib/story-route-handlers.ts` (`createStoryHeartPostHandler`), `apps/web/src/app/api/stories/[id]/heart/route.ts`, `apps/web/src/components/stories/story-interaction-footer.tsx`, `apps/web/src/components/stories/story-preset-utils.ts` (`applyStoryHeartedToFeed`); verified by `apps/web/src/__tests__/stories.integration.test.ts`, `apps/web/src/__tests__/story-route-handlers.test.ts`, and `apps/web/src/components/stories/__tests__/stories-ui.test.tsx`.

- [x] **AC-2 (Heart Notifications & Deduplication):** Hearting a story persists a `STORY_HEART` notification and delivers it in real time via `rt:events:notification` linking to `/stories/[storyId]`; toggling Heart off and on repeatedly produces zero duplicate notifications (`dedup_key = STORY_HEART:<storyId>`).
  - *Evidence:* `apps/web/src/lib/notifications.ts` (`buildNotificationDedupKey`, `createNotification`, `listNotifications`), `apps/web/src/lib/notification-types.ts` (`buildNotificationHref`, `realtimePayloadToNotificationDto`), `apps/web/src/lib/stories.ts` (`toggleStoryHeart`); verified by `apps/web/src/__tests__/stories.integration.test.ts` and `apps/web/src/lib/__tests__/notifications.test.ts`.

- [x] **AC-3 (Story Reply → Existing 1-on-1 Chat & Retry Safety):** Non-authors reply to an active accessible story via `POST /api/stories/[id]/reply` and `StoryInteractionFooter` (which auto-pauses playback on focus/typing and displays `"Reply sent"` + `"View chat"` link); the reply reuses or atomically creates the 1-on-1 `DIRECT` conversation (`direct_pair_key`), persists `messages.story_id` + `has_story_snapshot = true`, pushes live via `rt:events:message` with active `storySnapshot` (updating open threads & unread badges), and deduplicates retries via Redis `clientRequestId` (`storyReplyIdempotency`) + `dedup_key = STORY_REPLY:<messageId>`.
  - *Evidence:* `packages/shared/src/schemas/story.ts` (`replyToStorySchema`), `packages/shared/src/redis-keys.ts` (`storyReplyIdempotency`), `packages/shared/src/realtime.ts` (`messageStorySnapshotSchema`), `apps/realtime/src/pubsub-bridge.ts`, `apps/web/src/lib/stories.ts` (`replyToStory`), `apps/web/src/app/api/stories/[id]/reply/route.ts`, `apps/web/src/components/stories/story-interaction-footer.tsx`; verified by `packages/shared/src/__tests__/story-schemas.test.ts`, `apps/web/src/__tests__/stories.integration.test.ts`, `apps/web/src/__tests__/story-route-handlers.test.ts`, and `apps/web/src/components/stories/__tests__/stories-ui.test.tsx`.

- [x] **AC-4 (Story Reply Notifications):** Replying to a story persists a retry-safe `STORY_REPLY` notification identifying the actor and redirecting to `/messages?c=[conversationId]` across both SSR/API hydration and live Socket.IO `notification:new` pushes, with zero duplicates on retries.
  - *Evidence:* `apps/web/src/lib/notifications.ts`, `apps/web/src/lib/notification-types.ts`, `apps/web/src/components/notifications/notifications-view.tsx`; verified by `apps/web/src/__tests__/stories.integration.test.ts` and `apps/web/src/lib/__tests__/notifications.test.ts`.

- [x] **AC-5 (Clickable Messenger Story Snapshots):** Both reply sender and story author see a native Messenger-style 9:16 Story Snapshot attached above the reply bubble (for `IMAGE` and `TEXT` stories) and can click it to navigate directly to `/stories/[storyId]` while active and permitted; live incoming `message:new` / `message:unread` events and sidebar conversation previews render without refresh.
  - *Evidence:* `apps/web/src/lib/messaging.ts` (`hydrateMessageStorySnapshots` batched zero-N+1 hydration), `apps/web/src/components/messaging/story-snapshot-card.tsx`, `apps/web/src/components/messaging/chat-thread.tsx`, `apps/web/src/components/messaging/conversation-list.tsx`, `apps/web/src/components/messaging/messenger-view.tsx`; verified by `apps/web/src/__tests__/stories.integration.test.ts` and `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx`.

- [x] **AC-6 (Deterministic Fallback States & Privacy Enforcement):** Expired stories (`expires_at <= now()`) render non-clickable `"Story expired"` (with expired media URL and text stripped server-side), while deleted stories (`story_id IS NULL` with `has_story_snapshot = true`) and unauthorized `PRIVATE` stories render non-clickable `"Story unavailable"`; direct API attempts to heart or reply to another user's `PRIVATE` story return `403 Forbidden` (even when expired) and expired `PUBLIC` stories return `410 Gone`.
  - *Evidence:* `apps/web/src/lib/messaging.ts` (`hydrateMessageStorySnapshots`), `apps/web/src/lib/stories.ts` (`toggleStoryHeart`, `replyToStory`), `apps/web/src/components/messaging/story-snapshot-card.tsx`; verified by `apps/web/src/__tests__/stories.integration.test.ts` and `apps/web/src/components/messaging/__tests__/messenger-view.test.tsx`.

- [x] **AC-7 (Responsive UX & Automated Verification):** `StoryInteractionFooter`, author heart badge in `StoryViewer`, and `StorySnapshotCard` work cleanly across desktop and mobile viewports in Light & Dark modes, and all unit, component, PostgreSQL integration, lint, typecheck, and production build checks pass with zero errors.
  - *Evidence:* Full `atool verify FEAT-003 --json` (`exit_code: 0`) + PostgreSQL integration suite (`stories.integration.test.ts`, 5/5 passed).

---

## 2. Design Compliance Audit
- `workflow.design.enabled` is `false` (`docs/design/design-system.md` is `not-applicable`).
- [x] Visual tokens, typography, and component patterns align with SocialBook's Tailwind CSS v4 + `shadcn/ui` Light/Dark theme (`bg-card`, `bg-muted/70`, `border-border`, `text-foreground`, `text-muted-foreground`, `bg-primary`, and dark translucent glass controls on the 9:16 `StoryViewer` stage).
- [x] Responsive layout, keyboard/focus ergonomics (auto-pause on reply focus, Escape blurs input before closing viewer, keyboard shortcuts suppressed while typing), accessible `aria-label` / `aria-pressed` / `role="status"` / `role="alert"` attributes, and `motion-reduce` transitions verified.

---

## 3. Automated Check Results (`atool verify FEAT-003`)

| Check | Command | Status | Notes |
|---|---|---|---|
| Test | `pnpm test` | **PASSED** (`exit_code: 0`, 30.9s) | `packages/shared`: 12/12 files (50/50 tests); `packages/db`: 5/5 files (13/13 tests); `apps/realtime`: passed; `apps/web`: 49/49 files (224/224 tests) |
| PG Integration | `pnpm --filter @repo/web exec vitest run --config vitest.integration.config.ts src/__tests__/stories.integration.test.ts` | **PASSED** (`exit_code: 0`, 2.2s) | 5/5 integration tests passed against isolated PostgreSQL `facebook_clone_test` DB |
| Lint | `pnpm lint` | **PASSED** (`exit_code: 0`, 19.7s) | 0 errors, 0 warnings across all 4 workspace packages (React 19 Compiler clean) |
| Typecheck | `pnpm typecheck` | **PASSED** (`exit_code: 0`, 30.7s) | 0 errors across `@repo/shared`, `@repo/db`, `@repo/realtime`, `@repo/web` |
| Build | `pnpm build` | **PASSED** (`exit_code: 0`, 32.4s) | All packages + Next.js 16.4.6 Turbopack production build clean (`ƒ /api/stories/[id]/heart`, `ƒ /api/stories/[id]/reply`) |

### Remaining Notes & Follow-Ups
- Global visibility-aware Story Ring `<Avatar />` integration across Messenger list/header, Profiles, Feed/Posts/Comments, and Search/Discover plus full desktop & mobile Playwright E2E regression tests covering all 16 Stories scenarios are tracked in **`FEAT-004`** (next eligible spec).

---

## 4. Developer Sign-Off
- **Confirmed by Developer:** Yes
- **Date:** 2026-12-04
