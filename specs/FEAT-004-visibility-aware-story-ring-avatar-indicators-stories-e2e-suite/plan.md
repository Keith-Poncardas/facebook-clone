# Implementation Plan: FEAT-004 — Visibility-Aware Story Ring Avatar Indicators & Stories E2E Suite

## 1. Technical Approach

### Architecture & Module Boundaries
`FEAT-004` completes `PHASE-7` (*Stories / My Day*) with zero database schema changes by connecting the existing visibility-aware batched query helper (`getStoryRingStatusMap` in `apps/web/src/lib/stories.ts`) to every user-avatar surface in `apps/web`, unifying story ring presentation inside the shared `<Avatar />` primitive, adding a lightweight `<StoryAvatar />` trigger that launches the existing `StoryViewer` + `StoryInteractionFooter` overlay on click, and locking the entire 16-scenario Stories feature with desktop + mobile Playwright E2E regression tests.

1. **Shared `<Avatar />` Story Ring Primitive (`apps/web/src/components/ui/avatar.tsx`):**
   - Extend `Avatar` with optional `storyRing?: StoryRingStatus` (`'none' | 'unseen' | 'seen'`, default `'none'`) and `storyRingTone?: 'default' | 'on-media'` (default `'default'`).
   - Emit `data-story-ring={storyRing}` on the `AvatarPrimitive.Root` element so styling, accessibility verification, and E2E selectors share one canonical attribute.
   - Apply crisp, balanced Tailwind v4 ring tokens:
     - `'unseen'` (`'default'`): `ring-2 ring-primary ring-offset-2 ring-offset-background`
     - `'seen'` (`'default'`): `ring-2 ring-muted-foreground/45 ring-offset-2 ring-offset-background`
     - `'unseen'` (`'on-media'`): `ring-[2.5px] ring-primary ring-offset-2 ring-offset-black/40`
     - `'seen'` (`'on-media'`): `ring-2 ring-white/50 ring-offset-2 ring-offset-black/40`
     - `'none'`: no ring classes (exact existing behavior).
   - Refactor `StoryTray` (`apps/web/src/components/stories/story-tray.tsx`) to replace its inline ring utility strings with `<Avatar storyRing={group.hasUnseen ? 'unseen' : 'seen'} storyRingTone="on-media" />`.

2. **Interactive `<StoryAvatar />` Overlay Trigger (`apps/web/src/components/stories/story-avatar.tsx`):**
   - Wraps `<Avatar storyRing={effectiveRing} />` for standalone avatar slots (Profile Header, Chat Thread Header, Post Card author, Shared Post author, Comment author, Discover People widget).
   - Tracks local overrides keyed by `user.username` + incoming `storyRing` prop (avoiding synchronous `setState` in `useEffect` per React 19 Compiler ESLint rules):
     - When `effectiveRing !== 'none'` and `interactive` is true, renders a `<button type="button">` (`aria-label="View <Name>'s story"`) that fetches `GET /api/stories/users/${encodeURIComponent(user.username)}` and opens `StoryViewer` + `StoryInteractionFooter` in a portal/overlay.
     - As the user views slides (`onStoryViewed`), updates the open group state; once all stories in the group are marked viewed, transitions `effectiveRing` to `'seen'` immediately.
     - If the author deletes their last active story (`onStoryDeleted`), closes the viewer and transitions `effectiveRing` to `'none'`.
     - If a click encounters a stale ring (`group: null` or `404`/`410`/`403`), silently clears `effectiveRing` to `'none'` without crashing.
     - When `effectiveRing === 'none'` (or unauthenticated), falls back cleanly to `<Link href={href}><Avatar /></Link>` when `href` is supplied, or plain `<Avatar />` when `href` is omitted.
   - Row-level interactive containers where the whole row is already a `<button>` or `<Link>` (**Messenger Conversation List**, **Contacts Widget**, **SocialUserRow**, **NotificationsView**) render `<Avatar storyRing={...} />` directly so valid HTML (no nested interactive elements) and keyboard focus stay intact.

3. **Zero-N+1 Batched Backend Hydration Across All Surfaces:**
   - Reuse `getStoryRingStatusMap(db, viewerId, targetUserIds)` (2 indexed SQL queries max per page/batch; 0 SQL queries when `viewerId` is null or list is empty) inside every existing user-hydrating read service:
     - **Posts (`apps/web/src/lib/posts.ts` → `hydratePosts`):** Run `getStoryRingStatusMap(db, normalizedViewer, distinctAuthorIds)` inside the existing `Promise.all` (covering post authors + embedded shared post authors in one batch). Covers Newsfeed, Profile Timeline, Post Details, Post Search, and post mutations.
     - **Comments (`apps/web/src/lib/comments.ts`):** Run `getStoryRingStatusMap(db, normalizedViewer, uniqueAuthorIds)` alongside author loading for Level 1–3 comments in `listPostComments` (and single-comment mutations).
     - **Messaging (`apps/web/src/lib/messaging.ts` → `hydrateConversations`):** Run `getStoryRingStatusMap(db, viewerId, uniqueParticipantIds)` once per batch and attach `storyRing` to both `otherUser` and every entry in `participants`.
     - **Friends & Friend Requests (`apps/web/src/lib/friendships.ts`):** Run `getStoryRingStatusMap(db, viewerId, userIds)` in parallel with `getViewerRelationshipsMap` in `listUserFriends` (which also powers `ContactsWidget` via `/api/friends`) and `listPendingFriendRequests`.
     - **Follows (`apps/web/src/lib/follows.ts`):** Run `getStoryRingStatusMap(db, options.viewerId, userIds)` in `listUserFollowers` and `listUserFollowing` (returns `'none'` with 0 queries when unauthenticated).
     - **Search & Discover (`apps/web/src/lib/search.ts`):** Run `getStoryRingStatusMap(db, normalizedViewer, userIds)` in parallel with `getViewerRelationshipsMap` in `searchUsers` and `listDiscoverPeople`.
     - **Notifications (`apps/web/src/lib/notifications.ts`):** Run `getStoryRingStatusMap(db, viewerId, actorIds)` once in `listNotifications` and attach `storyRing` to each notification's `actor`.
     - **Profile Page (`apps/web/src/app/u/[username]/page.tsx`):** Compute `initialStoryRingStatus` via `getStoryRingStatusMap(db, session.user.id, [profile.id])` inside the authenticated SSR `Promise.all` (strictly `'none'` when unauthenticated). `getPublicProfileByUsername` and its shared Redis key `cache:profile:<username>` remain 100% viewer-agnostic.

4. **Desktop & Mobile Playwright E2E Suite (`apps/web/e2e/stories.spec.ts`):**
   - Covers all 16 Stories acceptance scenarios from `BATCH-001` across both `desktop-chromium` (`1280×800`) and `mobile-chromium` (`Pixel 5`) with isolated per-run random accounts and unique `x-forwarded-for` headers.
   - Exercises real image upload validation (spoofed/GIF rejection + valid 1×1 PNG story creation via `/api/uploads` when Cloudinary is configured, or deterministic verified DB `media_assets` + `/api/uploads` route interception fallback when Cloudinary credentials are not set in the test environment).
   - Exercises deterministic 24-hour expiry by updating `stories.expires_at` directly in PostgreSQL (`DATABASE_URL`) for the test story row and confirming immediate disappearance from feeds/rings, `410 Gone` from `/api/stories/[id]`, and `"Story expired"` in Messenger.

---

## 2. Planned File Changes

### Create
- `apps/web/src/components/stories/story-avatar.tsx` — Reusable interactive `<StoryAvatar />` component wrapping `<Avatar storyRing={...} />` with on-demand `/api/stories/users/[username]` fetch, `StoryViewer` + `StoryInteractionFooter` overlay, local `'unseen' → 'seen' / 'none'` state transition, and stale-ring fallback.
- `apps/web/src/lib/__tests__/story-rings.integration.test.ts` — PostgreSQL integration tests verifying batched visibility-aware `storyRing` hydration across Posts/Shared Posts, Comments, Messenger Conversations, Friends/Follows, Search/Discover, and Notifications (strict `PUBLIC` vs `PRIVATE`, friend isolation, expiry exclusion, `'unseen' → 'seen'` transition, and unauthenticated `'none'`).
- `apps/web/e2e/stories.spec.ts` — Complete desktop & mobile Playwright E2E regression suite covering all 16 Stories acceptance scenarios from `BATCH-001`.

### Modify
- `apps/web/src/components/ui/avatar.tsx` — Add `storyRing?: StoryRingStatus` (`'none' | 'unseen' | 'seen'`), `storyRingTone?: 'default' | 'on-media'`, and `data-story-ring` attribute.
- `apps/web/src/components/stories/story-tray.tsx` — Refactor `own-story-card` and `story-card-[username]` avatars to use `<Avatar storyRing={...} storyRingTone="on-media" />`.
- `apps/web/src/lib/post-types.ts` — Add optional `storyRing?: StoryRingStatus` on `PostAuthorDto`.
- `apps/web/src/lib/posts.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` inside `hydratePosts` for both post authors and embedded shared post authors.
- `apps/web/src/lib/comment-types.ts` — Add optional `storyRing?: StoryRingStatus` on `CommentAuthorDto`.
- `apps/web/src/lib/comments.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` when loading comment authors.
- `apps/web/src/lib/messaging-types.ts` — Add optional `storyRing?: StoryRingStatus` on `MessageSenderDto` and `ConversationParticipantDto`.
- `apps/web/src/lib/messaging.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` inside `hydrateConversations`.
- `apps/web/src/lib/social-relationships.ts` — Add optional `storyRing?: StoryRingStatus` on `SocialUserSummary` and optional `storyRing` argument on `serializePublicUser`.
- `apps/web/src/lib/friendships.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` in `listUserFriends` and `listPendingFriendRequests`.
- `apps/web/src/lib/follows.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` in `listUserFollowers` and `listUserFollowing`.
- `apps/web/src/lib/search.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` in `searchUsers` and `listDiscoverPeople`.
- `apps/web/src/lib/notification-types.ts` — Add optional `storyRing?: StoryRingStatus` on `NotificationActorDto`.
- `apps/web/src/lib/notifications.ts` — Batch-hydrate `storyRing` via `getStoryRingStatusMap` in `listNotifications`.
- `apps/web/src/app/u/[username]/page.tsx` — Compute per-viewer `initialStoryRingStatus` via `getStoryRingStatusMap` when authenticated (strictly `'none'` when unauthenticated) and pass to `ProfileView`.
- `apps/web/src/components/profile/profile-view.tsx` — Forward `initialStoryRingStatus` prop to `ProfileSocialPanel`.
- `apps/web/src/components/social/profile-social-panel.tsx` — Replace static profile header `<Avatar />` with `<StoryAvatar interactive={isAuthenticated} ... />`.
- `apps/web/src/components/messaging/conversation-list.tsx` — Pass `storyRing={directOther?.storyRing}` to direct conversation `<Avatar />` (keeping presence dot cleanly positioned on top).
- `apps/web/src/components/messaging/chat-thread.tsx` — Replace direct-chat header `<Avatar />` with `<StoryAvatar interactive ... />` (keeping online dot above ring without blocking clicks).
- `apps/web/src/components/messaging/contacts-widget.tsx` — Pass `storyRing={contact.storyRing}` to contact `<Avatar />`.
- `apps/web/src/components/posts/post-card.tsx` — Replace post author `<Link><Avatar /></Link>` with `<StoryAvatar href={...} interactive ... />`.
- `apps/web/src/components/posts/shared-post-embed.tsx` — Replace embedded original post author `<Link><Avatar /></Link>` with `<StoryAvatar href={...} interactive ... />`.
- `apps/web/src/components/comments/comment-item.tsx` — Replace comment author `<Link><Avatar /></Link>` with `<StoryAvatar href={...} interactive ... />`.
- `apps/web/src/components/search/discover-people-widget.tsx` — Replace discover person `<Link><Avatar /></Link>` with `<StoryAvatar href={...} interactive ... />`.
- `apps/web/src/components/social/social-user-row.tsx` — Pass `storyRing={user.storyRing}` to `<Avatar />`.
- `apps/web/src/components/notifications/notifications-view.tsx` — Pass `storyRing={item.actor.storyRing}` to actor `<Avatar />`.
- `apps/web/src/__tests__/ui-primitives.test.tsx` — Add unit tests verifying `<Avatar storyRing="none" | "unseen" | "seen" />` and `storyRingTone` classes and `data-story-ring` attributes.
- `apps/web/src/components/stories/__tests__/stories-ui.test.tsx` — Add UI component tests for `<StoryAvatar />` (click opens `StoryViewer`, viewing updates ring to `'seen'`, deleting last story updates ring to `'none'`, stale ring clears cleanly, `'none'` renders standard link/avatar) and Story Tray ring delegation.

---

## 3. Data & Migration Plan
**None.** All required tables (`stories`, `story_views`, `story_reactions`), foreign keys, and composite indexes (`stories_author_expires_created_idx`, `stories_expires_visibility_idx`) were created and migrated in `FEAT-001` (`0002_stories_my_day.sql`).

---

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Method & Target Tests |
|---|---|
| **AC-1 (`Avatar` Ring Primitive)** | `apps/web/src/__tests__/ui-primitives.test.tsx`: verify `'none'`, `'unseen'`, `'seen'`, `'default'` vs `'on-media'` classes and `data-story-ring` attribute. |
| **AC-2 (Story Tray Reuse)** | `apps/web/src/components/stories/__tests__/stories-ui.test.tsx`: verify Story Tray renders `<Avatar data-story-ring="unseen" | "seen" />` via shared primitive. |
| **AC-3 (Messenger Rings & Header Viewer)** | `story-rings.integration.test.ts` (conversation hydration) + `stories.spec.ts` (Messenger list & Chat Panel header rings + click header ringed avatar to open viewer). |
| **AC-4 (Profile Ring, Viewer & Cache Isolation)** | `stories-ui.test.tsx` (`StoryAvatar` overlay flow) + `stories.spec.ts` (authenticated `/u/[username]` ring click + `'unseen' → 'seen'`, unauthenticated `/u/[username]` strictly `'none'`). |
| **AC-5 (Feed, Posts, Shared Posts, Comments, Search, Discover, Friends, Notifications)** | `story-rings.integration.test.ts` (single batched `getStoryRingStatusMap` per hydrator across all 6 backend services) + `stories.spec.ts` (UI ring visibility & click across surfaces). |
| **AC-6 (Privacy, Expiry & Unauth Enforcement)** | `story-rings.integration.test.ts` + `stories.spec.ts`: `PRIVATE` stories yield `'none'` for friends & non-friends; expired stories yield `'none'`; unauthenticated callers receive `'none'`. |
| **AC-7 (All 16 Scenarios Desktop & Mobile E2E)** | `pnpm --filter @repo/web test:e2e -- e2e/stories.spec.ts` on both `desktop-chromium` and `mobile-chromium` projects (zero overflow, zero console/page errors). |
| **AC-8 (Quality Gates)** | `pnpm --filter @repo/web test:integration` (PostgreSQL `TEST_DATABASE_URL`), `atool verify FEAT-004 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), and Playwright E2E `stories.spec.ts`. |
