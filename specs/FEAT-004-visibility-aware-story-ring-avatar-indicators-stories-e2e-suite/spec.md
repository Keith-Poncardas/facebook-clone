---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-04T05:19:31Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Specification: FEAT-004 — Visibility-Aware Story Ring Avatar Indicators & Stories E2E Suite

## 1. Traceability
- **Roadmap Phase:** `PHASE-7` — *Stories (My Day), Chat Snapshots & Story Indicators*
- **Specification ID:** `FEAT-004` (`kind: feature`, Tier 2 — Full-SDD)
- **Batch Intake Origin:** `BATCH-001` (`docs/changes/BATCH-001-stories-my-day.md`, v2, approved)
- **Depends On:** `FEAT-001` (`IMPLEMENTED`), `FEAT-002` (`IMPLEMENTED`), `FEAT-003` (`IMPLEMENTED`)
- **Project Context References:** Section 4.4 (Profiles), Section 4.6 (Search & Discovery), Section 4.7 (Messaging), Section 4.8 (Notifications), Section 4.11 (Responsive UI & Theme), Section 4.13 (Stories / My Day), Section 7.1 (Security), Section 7.2 (Performance & Maintainability), `ADR-009`
- **Database Architecture References:** `docs/database/architecture.md` v3 (Sections 2.1, 2.2, 2.5, 2.6, 2.8 — `stories`, `story_views`, `story_reactions`, `messages.story_id`, `notifications.story_id`)

### Verbatim Raw Request
> `/agentic-feature FEAT-004`
>
> *(Queued ID pickup from `BATCH-001` — Section 6 "Blue Ring / Story Indicators" & Section 10 "Testing and Acceptance Criteria" covering all 16 Stories scenarios across desktop and mobile viewports.)*

### Context Impact Summary
- **Project Context (`docs/context/project-context.md`, v6):** Fully aligned — no further upstream deltas needed.
- **Database (`docs/database/architecture.md`, v3):** No new tables or migrations required. Reuses existing `stories`, `story_views`, composite indexes `stories_author_expires_created_idx` / `stories_expires_visibility_idx`, and the already-tested batched helper `getStoryRingStatusMap(db, viewerId, targetUserIds)` in `apps/web/src/lib/stories.ts`.
- **Design System (`workflow.design.enabled: false`):** Follows Tailwind CSS v4 + `shadcn/ui` Light/Dark tokens (`apps/web/src/components/ui/avatar.tsx`) and the archived reference `docs/design/references/stories-my-day-reference.jpg`.
- **Affected Modules:**
  - Shared UI primitives: `apps/web/src/components/ui/avatar.tsx`, new reusable `apps/web/src/components/stories/story-avatar.tsx` (interactive ringed-avatar trigger + lightweight `StoryViewer` overlay loader fetching `/api/stories/users/[username]`).
  - Story Tray refactor: `apps/web/src/components/stories/story-tray.tsx` (migrate inline ring classes to `<Avatar storyRing={...} storyRingTone="on-media" />`).
  - Backend DTOs & batched zero-N+1 hydration (`getStoryRingStatusMap`):
    - Posts & Newsfeed (`apps/web/src/lib/post-types.ts`, `apps/web/src/lib/posts.ts`)
    - Comments (`apps/web/src/lib/comment-types.ts`, `apps/web/src/lib/comments.ts`)
    - Messaging (`apps/web/src/lib/messaging-types.ts`, `apps/web/src/lib/messaging.ts`)
    - Social graph / Friends / Follows / Search & Discover (`apps/web/src/lib/social-relationships.ts`, `apps/web/src/lib/friendships.ts`, `apps/web/src/lib/follows.ts`, `apps/web/src/lib/search.ts`)
    - Notifications (`apps/web/src/lib/notification-types.ts`, `apps/web/src/lib/notifications.ts`)
    - Profile page (`apps/web/src/app/u/[username]/page.tsx` — computed per-viewer outside the shared Redis public profile cache!)
  - Frontend avatar consumers:
    - `apps/web/src/components/social/profile-social-panel.tsx` + `apps/web/src/components/profile/profile-view.tsx`
    - `apps/web/src/components/messaging/{conversation-list,chat-thread,contacts-widget}.tsx`
    - `apps/web/src/components/posts/{post-card,shared-post-embed}.tsx`
    - `apps/web/src/components/comments/comment-item.tsx`
    - `apps/web/src/components/search/discover-people-widget.tsx` + `apps/web/src/components/social/social-user-row.tsx`
    - `apps/web/src/components/notifications/notifications-view.tsx`
  - Automated Tests:
    - Unit & component tests (`apps/web/src/components/ui/__tests__` or `apps/web/src/__tests__/ui-primitives.test.tsx`, `apps/web/src/components/stories/__tests__/stories-ui.test.tsx`)
    - Backend batched ring hydration tests (zero N+1 + privacy/expiry/unauth enforcement across Posts, Comments, Messaging, Search/Discover, Friends/Follows, Profiles)
    - Full Desktop + Mobile Playwright E2E regression suite (`apps/web/e2e/stories.spec.ts`) covering all 16 Stories acceptance scenarios from `BATCH-001`.

---

## 2. Objective & Scope

### In Scope
1. **Reusable Story Ring Treatment on `<Avatar />` (`apps/web/src/components/ui/avatar.tsx`):**
   - Extend `Avatar` with optional `storyRing?: StoryRingStatus` (`'none' | 'unseen' | 'seen'`, default `'none'`) and `storyRingTone?: 'default' | 'on-media'` (default `'default'`).
   - Visual ring contract (consistent across Light & Dark themes):
     - `'unseen'`: crisp blue/primary ring (`ring-2 ring-primary ring-offset-2 ring-offset-background` in `'default'` tone; `ring-[2.5px] ring-primary ring-offset-2 ring-offset-black/40` in `'on-media'` tone).
     - `'seen'`: subtle muted/gray ring (`ring-2 ring-muted-foreground/45 ring-offset-2 ring-offset-background` in `'default'` tone; `ring-2 ring-white/50 ring-offset-2 ring-offset-black/40` in `'on-media'` tone).
     - `'none'` / omitted: zero ring classes (100% backwards-compatible with every existing `<Avatar />` caller).
   - Expose deterministic `data-story-ring={storyRing}` (`'none' | 'unseen' | 'seen'`) on the `<Avatar />` root element for accessibility diagnostics and automated test assertions.
2. **Interactive Story Ring Trigger (`StoryAvatar` / `StoryViewerModal`):**
   - Provide a lightweight reusable client wrapper (`apps/web/src/components/stories/story-avatar.tsx`) that renders `<Avatar storyRing={...} />` and, when `storyRing !== 'none'` and interactive mode is enabled:
     - Renders an accessible `<button type="button" aria-label="View <Name>'s story">` (never nested inside another `<button>` or `<a>`) that fetches `GET /api/stories/users/[username]` on click and opens the existing `StoryViewer` + `StoryInteractionFooter` overlay seamlessly.
     - Automatically updates the local ring state from `'unseen'` to `'seen'` when all active stories in the opened group have been viewed (and transitions to `'none'` if the author deletes their last active story inside the viewer).
     - Gracefully falls back (e.g., clears stale ring to `'none'` and shows a subtle non-blocking feedback message or navigates to `/u/[username]` when a story expired between SSR and click).
   - When `storyRing === 'none'` (or unauthenticated):
     - On Profile Header and Chat Thread Header: renders the standard non-interactive `<Avatar />` (preserving clean visual treatment).
     - On Post Author, Shared Post Author, Comment Author, and Discover People: renders the standard `<Link href="/u/[username]"><Avatar /></Link>` (zero behavior change when no story exists).
   - On row-level interactive containers where the entire row is already a button or link (**Messenger Conversation List**, **Contacts Widget**, **SocialUserRow** across Search/Friends/Followers, and **Notifications** items):
     - Render `<Avatar storyRing={...} />` directly without nested interactive buttons (preserving valid HTML, keyboard navigation, and row-click selection).
3. **Zero-N+1 Visibility-Aware Backend Ring Hydration Across All Application Surfaces:**
   - Reuse `getStoryRingStatusMap(db, viewerId, targetUserIds)` in a single batched lookup per request across:
     1. **Newsfeed, Profile Timeline, Post Detail & Post Search (`hydratePosts`):** Hydrates `post.author.storyRing` and `post.sharedPost.post.author.storyRing` in one combined batch of all unique author IDs.
     2. **Comments (`listPostComments` & single-comment hydrator):** Hydrates `comment.author.storyRing` across all Level 1–3 comment authors in one batch.
     3. **Messenger Conversations & Active Chat Panel (`hydrateConversations`):** Hydrates `conversation.otherUser.storyRing` and `conversation.participants[].storyRing` in one batch across returned conversations.
     4. **Friends, Requests, Followers, Following, Contacts Widget & Search/Discover People (`friendships.ts`, `follows.ts`, `search.ts`):** Hydrates `SocialUserSummary.storyRing` in one batch per page.
     5. **User Profile Page (`/u/[username]/page.tsx`):** Computes `initialStoryRingStatus` per authenticated viewer via `getStoryRingStatusMap(db, session.user.id, [profile.id])` in parallel with existing SSR queries (never cached in shared `cache:profile:<username>` Redis key; strictly `'none'` when unauthenticated).
     6. **Notifications (`listNotifications`):** Hydrates `notification.actor.storyRing` in one batch for all notification actors on the page.
     7. **Story Tray (`story-tray.tsx`):** Refactors inline ring classes onto shared `<Avatar storyRing={group.hasUnseen ? 'unseen' : 'seen'} storyRingTone="on-media" />`.
   - Note: Keep `AppShell` nav/menu, `PostComposer`, `CommentSection` composer input, and Settings avatars ring-free to avoid visual clutter.
4. **Comprehensive Stories E2E Regression Suite (`apps/web/e2e/stories.spec.ts`):**
   - Full Playwright E2E coverage executed across BOTH `desktop-chromium` (`1280×800`) and `mobile-chromium` (`Pixel 5`) verifying all **16 Stories acceptance scenarios** from `BATCH-001` (with zero horizontal overflow on mobile and zero console/page errors):
     1. Create an image-only story (zero caption/overlay inputs; validated upload & rendering).
     2. Create text stories using each of the 3 background style presets (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`).
     3. Enforce max 3 active stories per user (UI cap state + backend `409` rejection including concurrent creation race).
     4. Automatic 24-hour expiration (backdating `expires_at` in PostgreSQL verifies expired stories vanish from active feeds, viewer access (`410`), and story rings immediately).
     5. Multiple active stories from the same user group into 1 tray card and play sequentially in the slideshow viewer (progress bars, next/prev navigation, pause/resume).
     6. Friends can view `PUBLIC` stories.
     7. Non-friends can view `PUBLIC` stories.
     8. `PRIVATE` stories remain strictly inaccessible (`403`) to unauthorized viewers — including accepted friends — across API, Story Tray, Profile, and Story Rings; unauthenticated visitors see no story rings and cannot access `/stories/[id]` or `/api/stories/*`.
     9. Blue/primary ring appears only when the current viewer has permission to view `>= 1` active unseen story, transitions to muted/gray (`'seen'`) after viewing all active stories, and stays absent (`'none'`) for private/expired/unauthenticated cases — verified across Story Tray, Profile, Feed/Post/Comment, Messenger list & panel header, and Search/Discover.
     10. Heart reactions toggle on and off per story without duplicates (`story_reactions` uniqueness; author self-heart blocked).
     11. Story authors receive deduplicated real-time `STORY_HEART` notifications linking to `/stories/[storyId]`.
     12. Story replies automatically create/reuse 1-on-1 `DIRECT` conversations in existing Messenger and trigger `STORY_REPLY` notifications linking to `/messages?c=[conversationId]`.
     13. Messenger chat messages render the native story snapshot (`IMAGE` and `TEXT`) for both reply sender and story author.
     14. Both participants can click the story snapshot in Messenger to open the original story when still accessible.
     15. Expired stories display `"Story expired"` and deleted/inaccessible stories display `"Story unavailable"` inside Messenger instead of broken previews.
     16. All interactions work cleanly across both desktop and mobile viewports (no horizontal overflow, responsive controls).

### Out of Scope
- Real-time Socket.IO broadcasts for story ring mutations (explicitly excluded by `BATCH-001` Section 4b — story rings rely on fresh SSR + client revalidation / local post-view state transitions).
- Story ring overlays on Group Chat group-icon avatars (only individual user avatars display personal story rings; group icons remain group badges).
- Changes to database schema or migrations (already complete in `FEAT-001`).

---

## 3. Functional Requirements
1. **Shared `<Avatar />` Story Ring Contract:**
   - `<Avatar storyRing="unseen" />` renders the primary/blue ring and `data-story-ring="unseen"`.
   - `<Avatar storyRing="seen" />` renders the subtle muted/gray ring and `data-story-ring="seen"`.
   - `<Avatar storyRing="none" />` or `<Avatar />` renders no ring classes and `data-story-ring="none"`.
   - Presence dots (e.g., online indicator in `ConversationList`, `ChatThread`, `ContactsWidget`) remain clearly positioned above the avatar ring without clipping or visual collision.
2. **Consistent Visibility-Aware Ring Semantics Across Every Surface:**
   - Every surface derives `storyRing` exclusively from server-side `getStoryRingStatusMap(db, viewerId, targetUserIds)` (or `StoryGroupDto.hasUnseen` inside the Story Tray):
     - `viewerId == null` (unauthenticated) → strictly `'none'`.
     - Target user has `>= 1` active (`expires_at > now()`) accessible (`author_id = viewerId OR visibility = 'PUBLIC'`) story NOT in `story_views` for `viewerId` → `'unseen'`.
     - Target user has `>= 1` active accessible story and ALL are in `story_views` for `viewerId` → `'seen'`.
     - Target user has 0 active accessible stories (including when target only has `PRIVATE` stories authored by someone other than `viewerId`, even if they are accepted friends, or only expired stories) → `'none'`.
3. **Interactive Ring-to-Viewer Flow:**
   - Clicking a ringed avatar (`storyRing === 'unseen' | 'seen'`) on Profile Header, Chat Thread Header, Post Card author, Shared Post author, Comment author, or Discover People widget fetches `GET /api/stories/users/[username]` and launches `StoryViewer` + `StoryInteractionFooter` directly as a full-screen overlay without leaving the current page.
   - Watching all active slides updates the clicked avatar's ring to `'seen'` immediately without requiring a full page reload.
   - Deleting the author's last remaining active story inside the opened viewer updates the avatar's ring to `'none'` immediately.
   - Clicking the author's display name / `@username` continues to navigate directly to `/u/[username]` regardless of story ring state.
4. **Zero-N+1 Hydration & Public Cache Isolation:**
   - Every list endpoint/SSR query executes at most ONE `getStoryRingStatusMap` call per page/batch (max 2 indexed SQL queries for the entire page regardless of list size, and 0 SQL queries when `viewerId` is null or the target ID list is empty).
   - `getPublicProfileByUsername` (Redis key `cache:profile:<username>`) MUST remain strictly viewer-agnostic and MUST NEVER include `storyRing`. `/u/[username]/page.tsx` computes `initialStoryRingStatus` independently when `session` is present.
5. **Playwright E2E Suite (`apps/web/e2e/stories.spec.ts`):**
   - Runs cleanly under both `desktop-chromium` and `mobile-chromium` projects via `pnpm --filter @repo/web test:e2e`.
   - Uses isolated per-run random usernames and unique `x-forwarded-for` headers (matching existing `e2e/*.spec.ts` conventions) so parallel desktop + mobile runs never collide on rate limits or user records.
   - Verifies image-only upload end-to-end (using a valid generated 1×1 PNG buffer through `/api/uploads` when Cloudinary is configured, or deterministic fallback if Cloudinary credentials are absent in CI, while always exercising magic-byte/GIF/size rejection against `/api/uploads`).
   - Verifies 24h expiry deterministically by updating `stories.expires_at = NOW() - INTERVAL '1 minute'` in PostgreSQL for the test story row and confirming immediate disappearance from Story Tray, rings, and `410` / `"Story expired"` responses.

---

## 4. Data & Interface Contracts

### Shared Type Extensions (Backwards-Compatible Optional Fields)
All existing DTOs add an optional `storyRing?: StoryRingStatus` (from `@repo/shared`, `'none' | 'unseen' | 'seen'`) so existing tests and callers remain 100% compatible without breaking changes:
- `PostAuthorDto` (`apps/web/src/lib/post-types.ts`): `storyRing?: StoryRingStatus`
- `CommentAuthorDto` (`apps/web/src/lib/comment-types.ts`): `storyRing?: StoryRingStatus`
- `MessageSenderDto` (`apps/web/src/lib/messaging-types.ts`): `storyRing?: StoryRingStatus`
- `ConversationParticipantDto` (`apps/web/src/lib/messaging-types.ts`): `storyRing?: StoryRingStatus`
- `SocialUserSummary` (`apps/web/src/lib/social-relationships.ts`): `storyRing?: StoryRingStatus`
- `NotificationActorDto` (`apps/web/src/lib/notification-types.ts`): `storyRing?: StoryRingStatus`

### Component Contracts
- **`Avatar` (`apps/web/src/components/ui/avatar.tsx`):**
  ```ts
  export interface AvatarProps extends React.ComponentProps<typeof AvatarPrimitive.Root> {
    storyRing?: StoryRingStatus;
    storyRingTone?: 'default' | 'on-media';
  }
  ```
- **`StoryAvatar` (`apps/web/src/components/stories/story-avatar.tsx`):**
  ```ts
  export interface StoryAvatarProps {
    user: {
      id?: string;
      name: string;
      username: string;
      image: string | null;
      storyRing?: StoryRingStatus;
    };
    storyRing?: StoryRingStatus;
    storyRingTone?: 'default' | 'on-media';
    sizeClassName?: string;
    fallbackClassName?: string;
    avatarClassName?: string;
    href?: string; // Optional profile link fallback when storyRing === 'none'
    interactive?: boolean; // true = click opens StoryViewer when storyRing !== 'none'
    testId?: string;
    onStoryRingChange?: (next: StoryRingStatus) => void;
  }
  ```
- **`ProfileView` & `ProfileSocialPanel`:**
  - Accept optional `initialStoryRingStatus?: StoryRingStatus` (defaults to `'none'`), passed from `/u/[username]/page.tsx` when `session` is present.

### Existing APIs Reused (No New Routes Required)
- `GET /api/stories/users/[username]` — fetches the viewer-authorized active `StoryGroupDto | null` when a user clicks a ringed avatar.
- `POST /api/stories/[id]/view` — marks slides viewed as the user advances through the overlay.
- `POST /api/stories/[id]/heart`, `POST /api/stories/[id]/reply`, `DELETE /api/stories/[id]` — reused via existing `StoryViewer` + `StoryInteractionFooter`.

---

## 5. Edge Cases, Error Handling & Security
- **Unauthenticated Isolation:** Unauthenticated visitors on `/u/[username]` or `/posts/[id]` MUST NEVER receive story rings (`storyRing` is always `'none'`, `getStoryRingStatusMap` executes 0 queries when `viewerId == null`) and MUST NOT see interactive story triggers.
- **No Private Story Leakage via Rings (Privacy Oracle Prevention):** If Alice has ONLY `PRIVATE` active stories, Bob (even if accepted friend of Alice) receives `storyRing: 'none'` everywhere — on Alice's profile, in Messenger list & chat header, in feed posts/comments, in Search/Discover, and in Friends lists. Only Alice herself sees a ring on her own avatar when she has an active `PRIVATE` story.
- **Cache Poisoning Prevention:** `getPublicProfileByUsername` caches public profile fields in Redis (`cache:profile:<username>`) shared across all viewers; `storyRing` is NEVER written to or read from that cache.
- **Stale Ring Race (Story Expired/Deleted Between Page Render and Click):** If a user clicks a ringed avatar whose stories expired or were deleted moments before the click, `GET /api/stories/users/[username]` returns `{ group: null }` (or `404`/`401`); `StoryAvatar` clears its local ring to `'none'` cleanly without crashing or opening an empty modal.
- **No Nested Interactive Elements:** In `ConversationList`, `ContactsWidget`, `SocialUserRow`, and `NotificationsView` (where the parent row is already a `<button>` or `<Link>`), `<Avatar storyRing={...} />` is rendered non-interactively so accessibility trees and click handlers stay clean.
- **React 19 Compiler & ESLint Compliance:** Avoid synchronous `setState` inside `useEffect` and avoid JSX construction inside `try/catch`; use clean state resets and memoized callbacks.
- **Mobile & Desktop Responsiveness:** Ring offsets and presence dots must not cause horizontal overflow (`scrollWidth <= clientWidth + 1`) on `393px` mobile viewports or overlap adjacent text.

---

## 6. Acceptance Criteria
- [ ] **AC-1 (`Avatar` Story Ring Primitive):** `<Avatar storyRing="unseen" | "seen" | "none" />` renders the blue/primary ring for `'unseen'`, subtle muted/gray ring for `'seen'`, and zero ring styling for `'none'`, exposing `data-story-ring` consistently in both Light and Dark themes.
- [ ] **AC-2 (Story Tray Reuse):** `StoryTray` renders both `Your story` and other users' avatar rings through the shared `<Avatar storyRing={...} storyRingTone="on-media" />` primitive with zero duplicate ad-hoc ring logic.
- [ ] **AC-3 (Messenger Rings & Chat Header Viewer):** Messenger conversation list items, Contacts widget rows, and the active Chat Panel header display accurate visibility-aware story rings for 1-on-1 participants; clicking a ringed avatar in the Chat Panel header opens that user's active slideshow overlay.
- [ ] **AC-4 (Profile Page Ring & Viewer):** Authenticated visitors on `/u/[username]` see the profile owner's accurate story ring (`unseen`/`seen`/`none`) and can click a ringed profile avatar to open their active slideshow overlay; unauthenticated visitors always see `'none'` and `cache:profile:<username>` remains viewer-agnostic.
- [ ] **AC-5 (Feed, Posts, Shared Posts, Comments, Search/Discover, Friends & Notifications Rings):** All user avatars across Newsfeed/Posts, Shared Post embeds, Nested Comments, Search & Discover People, Friends/Followers lists, and Notifications display visibility-aware story rings hydrated via single batched `getStoryRingStatusMap` queries (zero N+1), and ringed standalone avatars (Posts, Shared Posts, Comments, Discover People) open the user's slideshow overlay on click while user names keep linking to `/u/[username]`.
- [ ] **AC-6 (Strict Privacy & Expiry Enforcement):** Automated backend and UI tests confirm `PRIVATE` stories never produce a ring for other users (including accepted friends), expired stories (`expires_at <= now()`) never produce a ring, viewing all active stories transitions the ring from `'unseen'` to `'seen'`, and unauthenticated callers always receive `'none'`.
- [ ] **AC-7 (Complete 16-Scenario Desktop & Mobile Playwright E2E Suite):** `apps/web/e2e/stories.spec.ts` passes on BOTH `desktop-chromium` and `mobile-chromium` covering all 16 Stories acceptance scenarios from `BATCH-001` (image-only creation, 3-style text creation, 3-active-story cap + concurrency, 24h auto-expiry, grouped sequential slideshow, friend & non-friend `PUBLIC` access, strict `PRIVATE` denial including friends, visibility-aware blue/muted rings, heart toggle without duplicates, deduplicated `STORY_HEART` notifications, DM story reply auto-create/reuse + `STORY_REPLY` notifications, native Messenger story snapshots for both participants, clickable snapshot open, `"Story expired"` vs `"Story unavailable"` fallbacks, and clean desktop + mobile layouts with zero overflow).
- [ ] **AC-8 (Quality Gates):** `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, PostgreSQL integration tests, and Playwright E2E (`stories.spec.ts`) all pass cleanly.

---

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
