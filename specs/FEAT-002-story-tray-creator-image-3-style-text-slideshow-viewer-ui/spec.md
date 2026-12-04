---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-04T03:57:31Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Specification: FEAT-002 — Story Tray, Creator (Image & 3-Style Text) & Slideshow Viewer UI

## 1. Traceability
- **Roadmap Phase:** `PHASE-7` (`Stories (My Day), Chat Snapshots & Story Indicators`)
- **Specification ID:** `FEAT-002`
- **Batch Intake Origin:** `docs/changes/BATCH-001-stories-my-day.md` (approved `v2`, hash `f7821eb0`)
- **Depends On:** `FEAT-001` (`IMPLEMENTED` — Stories Data Model, Cloudinary Upload Surface & Core Stories API)
- **Project Context References:** Sections `4.10`, `4.12`, `4.13`, `7.1`, `7.2`; `docs/design/references/stories-my-day-reference.jpg`; `ADR-006`, `ADR-009`
- **Tier:** Tier 2 — Large Cohesive Full-SDD (hands off to `/agentic-plan FEAT-002` after approval)

### Verbatim Raw Request (Relevant Excerpt from `BATCH-001`)
> Implement a fully functional **Stories / My Day** feature inspired by Facebook Stories. I have attached a reference image that you should use as the primary visual reference for the implementation. Follow its layout and design direction while adapting it to the existing application's UI and design system.
> - **Creating Stories:** Image-only uploads (no captions or text overlays on uploaded image stories) and Text-based stories with decorative backgrounds (provide exactly three background style options, allow selecting preferred background before publishing, display text prominently and keep it readable against the selected background). Maximum **3 active stories** at a time; prevent creating another until an existing story expires (24h) or is deleted.
> - **Story Viewer:** Display a progress/timer indicator at the top of the viewer; automatically advance to the next story when the current story finishes; if a user has multiple stories, display them in a slideshow sequence; support navigating between stories and users; allow users to pause or resume story playback; display the author's avatar and name; make the viewer responsive on desktop and mobile. Multiple stories from one user appear as a single story group with a slideshow experience rather than separate entries in the story feed.
> - **UI/UX:** Follow Facebook's familiar Stories interaction patterns while maintaining the application's existing design system and component conventions (Light/Dark theme, smooth transitions, proper loading/empty/error/expired states, desktop & mobile responsive).

---

## 2. Objective & Scope

### Context Impact Summary
- **Project Context (`v6`):** Fully aligned with Section 4.13 (Stories / My Day) and Section 4.12 (SEO/noindex boundaries). No upstream context delta required.
- **Database (`v3`):** Consumes existing `FEAT-001` schema (`stories`, `story_views`, `media_assets`) and server services (`listStoryFeed`, `getStoryById`, `createStory`, `deleteStory`, `recordStoryView`, `listStoryViews`) with zero database schema changes.
- **Design System:** `workflow.design.enabled` is `false`; UI follows existing Tailwind CSS v4 + `shadcn/ui` tokens (`bg-card`, `text-card-foreground`, `bg-primary`, `border-border`, Light/Dark modes) and the archived Facebook Stories reference at [`docs/design/references/stories-my-day-reference.jpg`](file:///c:/Users/keith/OneDrive/Documents/GitHub/facebook-clone/docs/design/references/stories-my-day-reference.jpg).
- **Affected Existing Modules:**
  - `apps/web/src/app/feed/page.tsx` — SSR-fetch initial `StoryFeedResponseDto` via `listStoryFeed({ db }, active.user.id)` in parallel with posts/discover/unread counts and pass into `NewsfeedView`.
  - `apps/web/src/components/posts/newsfeed-view.tsx` — Render `<StoryTray />` directly below `<PostComposer />` and above the newsfeed posts list.
  - `apps/web/src/lib/upload-client.ts` — Add client-side `validateStoryImageFileClient` and `uploadStoryImage` targeting `POST /api/uploads` with `purpose: 'STORY_IMAGE'` (`<= 4 MB`, JPEG/PNG/WebP only — strictly no GIF).
  - `apps/web/src/lib/seo.ts` — Add `'/stories'` to `ROBOTS_DISALLOW_PATHS` so `/robots.txt` disallows all story deep-links.
  - New UI modules under `apps/web/src/components/stories/` and new route `apps/web/src/app/stories/[id]/page.tsx`.

### In Scope
1. **Newsfeed Story Tray (`<StoryTray />`):**
   - Placed directly below `<PostComposer />` (`"What's on your mind, [Name]?"`) and above the first post in `NewsfeedView`, matching `docs/design/references/stories-my-day-reference.jpg`.
   - Horizontal scrollable rail of portrait (~9:16, e.g., `w-28 h-48` on mobile, `sm:w-32 sm:h-52`) `rounded-xl` cards:
     - **Card 1 — `"Create story"`:** Top ~70% shows the signed-in user's profile avatar/photo (or clean styled initials surface when no avatar exists), a centered overlapping circular `bg-primary` `+` button with crisp border ring, and `"Create story"` label on the bottom ~30% card surface (`bg-card`). When the user already has `3 / 3` active stories, displays a subtle limit indicator (`"3/3"`) and clicking opens the creator modal in its clear active-cap state (allowing the user to manage/view their stories or delete one to free a slot).
     - **Card 2 — `"Your story"` (shown only when `ownGroup` has `>= 1` active story):** Full-bleed preview of the user's latest active story (image thumbnail or stylized gradient text preview), subtle top-left avatar with ring indicator (`unseen` primary ring or `seen` muted ring) + subtle story count pill when `> 1` active stories (e.g., `2`, `3`), bottom dark scrim, and `"Your story"` label. Clicking opens the Slideshow Viewer starting at the user's story group.
     - **Subsequent Cards — Other Users' Story Groups (`groups`):** One card per user (never splitting multiple stories from one user into separate cards), ordered unseen-first newest-first then seen newest-first (matching `GET /api/stories/feed`). Each card shows a full-bleed preview thumbnail of the group's preview story (first unseen story, or latest story if all seen), top-left circular author avatar with **blue/primary ring** (`ring-primary`) when `hasUnseen === true` or **subtle muted ring** (`ring-muted-foreground/50`) when `hasUnseen === false`, bottom dark gradient scrim, and author display name (`line-clamp-2`).
   - **Desktop Horizontal Scroll Chevrons:** Subtle circular floating right/left scroll arrow buttons (matching the circular `>` button on the right edge in the reference image) shown when horizontal overflow exists; smooth touch scrolling on mobile (`overflow-x-auto`).
   - **Client Revalidation & Optimistic Updates:** Creating a story immediately updates `ownGroup` and `ownActiveCount` in the tray; viewing stories updates local `hasViewed` / `hasUnseen` and re-sorts/updates ring styling cleanly; deleting a story removes it from `ownGroup` (and hides `"Your story"` if 0 remain) and decrements `ownActiveCount`.
   - **Loading & Error States:** Clean skeleton shimmer cards when refreshing and a non-intrusive retry banner if client refresh fails.

2. **Story Creator Modal (`<StoryCreatorDialog />`):**
   - Responsive `Dialog` supporting **two mutually exclusive content modes**:
     - **Image Story (`IMAGE`):**
       - Single file picker / drag-and-drop surface accepting strictly `image/jpeg,image/png,image/webp` (`<= 4 MB`, **no GIF**).
       - Uploads via `uploadStoryImage` (`POST /api/uploads` with `purpose: 'STORY_IMAGE'`) with clear upload progress/loading state, inline client validation error messages, and full 9:16 image preview + *"Replace"* / *"Remove"* action.
       - **Strict Constraint:** Zero caption input, zero text overlay controls, zero sticker/filter overlays.
     - **Text Story (`TEXT`):**
       - Prominent live 9:16 preview card rendering centered high-contrast white typography against the selected background preset.
       - **Exactly 3 selectable background style swatches** sourced directly from `STORY_BACKGROUND_PRESETS` (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`), with accessible labels (`aria-pressed` / radio semantics) and visible active ring indicator.
       - Text input/textarea capped at **280 characters** (`LIMITS.STORY_TEXT_MAX_LENGTH`) with live character counter (`0 / 280`) and whitespace-trimmed non-empty validation.
   - **Visibility Selector (Both Modes):**
     - Explicit segmented/radio control for **`PUBLIC`** (*"Public — Anyone signed in can view"*) vs **`PRIVATE`** (*"Private — Only you can view"*), defaulting to `PUBLIC` with clear helper text reinforcing that `PRIVATE` is strictly author-only.
   - **3-Active-Story Cap Enforcement:**
     - Displays current slot usage (e.g., `"1 of 3 active stories"`).
     - When `ownActiveCount >= 3`, disables the `"Share story"` submit action and displays a clear inline notice (*"You already have 3 active stories. Wait for one to expire after 24 hours or delete an existing story to post a new one."*) with a convenient shortcut button (`"View your stories"`) that opens the user's own slideshow viewer so they can delete one if desired.
     - Gracefully surfaces backend `409 Conflict` (`ACTIVE_STORY_LIMIT_REACHED`) or `429 Too Many Requests` errors if triggered concurrently.

3. **Responsive Slideshow Story Viewer (`<StoryViewer />`):**
   - Full-screen overlay viewer (`role="dialog"`, `aria-modal="true"`) launchable directly from `<StoryTray />` AND rendered directly on the dedicated `/stories/[id]` route.
   - **Responsive Layout:**
     - **Desktop (`>= sm`):** Dark theater backdrop (`bg-black/95`) with centered portrait 9:16 stage (`aspect-[9/16] max-h-[90dvh] rounded-2xl overflow-hidden shadow-2xl`), outer circular Prev/Next navigation buttons, and top-right Close (`X`) button.
     - **Mobile (`< sm`):** Full-viewport edge-to-edge (`h-dvh w-full`) vertical stage with safe-area padding, unobtrusive tap zones, and responsive touch targets (`>= 44x44px`).
   - **Top Segmented Progress / Timer Bars:**
     - Renders `N` equal-width segments matching the active user group's story count (`1` to `3`).
     - Completed stories fill `100%`; current story animates smoothly from `0%` → `100%` over **5 seconds (`5000ms`)**; upcoming stories remain `0%`.
     - Automatically advances to the next story in the group when the 5-second timer completes; when the last story of a group finishes, seamlessly advances to the next user group (or closes the viewer when the final story of the final group completes).
     - Respects `prefers-reduced-motion` without breaking timer progression.
   - **Playback Controls & Navigation:**
     - **Pause / Resume:** Explicit Pause/Play header button (`aria-label`), press-and-hold on the story canvas (`onPointerDown` / `onPointerUp` / `onPointerCancel`), and `Space` key toggle. Automatically pauses when the Viewers drawer or Delete confirmation dialog is open, and pauses if the browser tab becomes hidden (`visibilitychange`).
     - **Story & User Navigation:** Left third tap zone (previous story, or last story of previous user group if at index 0), right two-thirds tap zone (next story, or first story of next user group if at last index), desktop circular Prev/Next chevron buttons, and keyboard shortcuts (`ArrowLeft`, `ArrowRight`, `Escape` to close).
   - **Story Header & Content Canvas:**
     - Header overlays a subtle top gradient scrim displaying: author `<Avatar />` + display name (linking to `/u/[username]`), relative timestamp (e.g., `"2h ago"`), subtle `Only me` lock badge when `visibility === 'PRIVATE'`, Pause/Play toggle, Delete button (author only), and Close button.
     - `IMAGE` story renders full-bleed `object-contain` / `object-cover` image on dark backdrop with loading shimmer and broken-image fallback; **zero captions or text overlays**.
     - `TEXT` story renders the matching `STORY_BACKGROUND_PRESETS` gradient background with prominent centered readable white text (`whitespace-pre-wrap break-words`).
   - **Automatic View Recording:**
     - When an active story becomes the current slide (and is not yet viewed by the current user or is another user's story), dispatches `POST /api/stories/[id]/view` once per story ID (deduplicated client-side per session) and propagates `onStoryViewed(storyId, authorId)` back to `<StoryTray />` so ring/seen state updates immediately without reloading.
   - **Author-Only Controls (Viewers List & Manual Delete):**
     - **Viewers Button & Drawer:** Shown strictly when `currentGroup.isOwn === true`. Displays eye icon + non-author view count (`story.viewCount ?? 0`). Clicking pauses playback, opens a clean slide-up / overlay sheet, and fetches `GET /api/stories/[id]/views` showing viewer avatars, names, `@username` links to `/u/[username]`, and relative viewed timestamps (with loading skeleton, `"No viewers yet"` empty state, and error retry state).
     - **Manual Delete:** Trash icon button in header (author only) pauses playback and opens a confirmation prompt (*"Delete this story? This cannot be undone and will immediately free up one of your 3 active story slots."*). Confirming calls `DELETE /api/stories/[id]`, notifies parent state (`onStoryDeleted`), and smoothly advances to the next remaining story (or closes viewer if none remain).
   - **Footer Extension Slot for `FEAT-003`:**
     - Accepts an optional `renderFooter?: (context: { story: StoryItemDto; group: StoryGroupDto; isPaused: boolean; setPaused: (paused: boolean) => void }) => React.ReactNode` prop so `FEAT-003` can cleanly mount Heart reactions and the Messenger Reply input without modifying viewer mechanics.

4. **Dedicated Authenticated Deep-Link Route (`/stories/[id]`):**
   - `apps/web/src/app/stories/[id]/page.tsx`:
     - `export const dynamic = 'force-dynamic';`
     - `export const metadata: Metadata = { title: 'Story', robots: NOINDEX_ROBOTS, openGraph: null, twitter: null };`
     - Enforces authentication via `requirePageSession('/stories/' + id)`.
     - Loads `getStoryById({ db }, active.user.id, id)` on the server and renders:
       - **Active & Permitted:** `<StoryDeepLinkClient />` hosting `<StoryViewer />` initialized directly at the requested story's index within the author's active group, with Close returning to `/feed` (or previous in-app history).
       - **Expired (`410 Gone`):** Clean `"Story expired"` state card explaining that stories expire after 24 hours, with a primary button back to `/feed`.
       - **Forbidden / Private (`403 Forbidden`) or Missing (`404 Not Found` / invalid UUID):** Clean `"Story unavailable"` state card (never revealing private story details or author metadata) with a primary button back to `/feed`.
   - Update `ROBOTS_DISALLOW_PATHS` in `apps/web/src/lib/seo.ts` to include `'/stories'`.

### Out of Scope
- Heart reaction toggle API/UI, Story Reply Messenger integration, chat story snapshots, and `STORY_HEART` / `STORY_REPLY` notifications (**deferred to `FEAT-003`**).
- Global Story Ring integration inside `<Avatar />` across Messenger, Profiles, Posts, Comments, and Search/Discover (**deferred to `FEAT-004`** — `FEAT-002` renders story rings strictly inside `<StoryTray />` cards).
- Full cross-feature Playwright E2E regression suite covering all 16 Stories scenarios (**deferred to `FEAT-004`** — `FEAT-002` delivers focused Vitest + Testing Library unit/component/route tests verifying tray, creator, viewer, deep-link, and SEO boundaries).
- Post-publish editing of stories, image captions/stickers/filters, video stories, or unauthenticated public story viewing (explicitly excluded by `BATCH-001` & Project Context Section 4.13).

---

## 3. Functional Requirements

1. **FR-1 — SSR-Hydrated Newsfeed Story Tray:**
   - `/feed` fetches `listStoryFeed({ db }, active.user.id)` in `Promise.all` alongside newsfeed posts, discover people, and unread counts.
   - `<StoryTray />` renders directly beneath `<PostComposer />` inside `<NewsfeedView />`.
   - Tray displays `Create story` first, `Your story` second (only when `ownGroup` has `>= 1` active story), followed by `groups` in backend order (unseen newest-first, then seen newest-first).
   - Multiple active stories from the same user always collapse into **one** tray card.
2. **FR-2 — Reference-Aligned Visual Card Design:**
   - `Create story` card shows user's avatar/photo in the upper ~70%, centered overlapping circular primary `+` icon button with ring separation, and `"Create story"` label below.
   - Story group cards render vertical ~9:16 rounded (`rounded-xl`) thumbnails: for `IMAGE` stories, the Cloudinary image (`object-cover`); for `TEXT` stories, the matching `STORY_BACKGROUND_PRESETS` gradient with scaled centered text preview.
   - Top-left circular author avatar on story cards displays a blue/primary ring (`ring-primary`) when `hasUnseen` is true and a muted ring when all stories in the group are viewed.
   - Desktop displays left/right circular scroll buttons when the horizontal rail overflows.
3. **FR-3 — Image-Only Story Creation:**
   - Selecting Image mode allows picking a single JPEG, PNG, or WebP file (`<= 4 MB`); rejects GIF and unsupported types client-side before uploading, and surfaces any server-side validation error cleanly.
   - Uploads via `POST /api/uploads` with `purpose: 'STORY_IMAGE'`, then submits `{ type: 'IMAGE', mediaAssetId, visibility }` to `POST /api/stories`.
   - Must NOT render any caption, description, or text overlay input for image stories.
4. **FR-4 — 3-Style Text Story Creation:**
   - Selecting Text mode provides a text input (`<= 280` chars) with live character counter and **exact 3 background style buttons** (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE` from `STORY_BACKGROUND_PRESETS`).
   - Live 9:16 preview reflects the entered text and selected gradient immediately with high-contrast white text across Light and Dark themes.
   - Submits `{ type: 'TEXT', textContent, backgroundStyle, visibility }` to `POST /api/stories`.
5. **FR-5 — Active Cap & Visibility Controls in Creator:**
   - Visibility toggle explicitly offers `PUBLIC` and `PRIVATE` with unambiguous descriptions (`PUBLIC`: anyone signed in; `PRIVATE`: only you).
   - When `ownActiveCount >= 3`, creator blocks publishing with a clear limit message and shortcut to open `"Your story"` so the user can delete an active story if desired.
6. **FR-6 — Slideshow Story Viewer Playback & Navigation:**
   - Opening any group starts at the group's first unseen story (or index `0` if all stories in the group are already viewed, or explicit `initialStoryId` when deep-linked).
   - Each story plays for **5 seconds (`5000ms`)** with smooth top segmented progress bars and auto-advances through the user's stories and across subsequent user groups.
   - Supports pause/resume (button, press-and-hold, `Space`), prev/next story & user navigation (tap zones, desktop chevrons, `ArrowLeft`/`ArrowRight`), and closing (`X`, `Escape`, backdrop click on desktop).
7. **FR-7 — View Tracking, Author Viewer List & Early Manual Deletion:**
   - Viewing a story automatically posts to `POST /api/stories/[id]/view` once and updates local tray `hasViewed` / `hasUnseen` state immediately.
   - Authors see a viewer count control on their own stories; opening it pauses playback and fetches `GET /api/stories/[id]/views` to list viewers (avatar, name, username, viewed timestamp, never emails).
   - Authors can delete any of their active stories via a confirmation prompt calling `DELETE /api/stories/[id]`, immediately decrementing `ownActiveCount`, updating `ownGroup`, and advancing/closing the viewer cleanly.
8. **FR-8 — Authenticated `/stories/[id]` Deep-Link & SEO Protection:**
   - `/stories/[id]` requires authentication (`requirePageSession`), emits `noindex, nofollow`, and `/robots.txt` disallows `/stories`.
   - Renders the active story slideshow starting at `id` when accessible, `"Story expired"` on `410`, and `"Story unavailable"` on `403`/`404`/invalid UUID without leaking private metadata.

---

## 4. Data & Interface Contracts

### Reused Backend APIs (Delivered in `FEAT-001`)
- `POST /api/uploads` (`multipart/form-data`: `file`, `purpose: 'STORY_IMAGE'`) → `{ asset: { id, secureUrl, mimeType, width, height } }`
- `POST /api/stories` → `CreateStoryResponseDto` (`{ story, activeCount }`) | `409` (`ACTIVE_STORY_LIMIT_REACHED`) | `422` | `429`
- `GET /api/stories/feed` → `StoryFeedResponseDto` (`{ ownGroup, groups, ownActiveCount, maxActiveStories }`)
- `GET /api/stories/[id]` → `StoryDetailResponseDto` (`{ story, group }`) | `401` | `403` | `404` | `410`
- `DELETE /api/stories/[id]` → `DeleteStoryResponseDto` (`{ deleted: true, id, activeCount }`)
- `POST /api/stories/[id]/view` → `RecordStoryViewResponseDto` (`{ storyId, viewed: true, viewedAt }`)
- `GET /api/stories/[id]/views` → `StoryViewsListResponseDto` (`{ storyId, totalViews, viewers }`)

### New Client Upload Helper (`apps/web/src/lib/upload-client.ts`)
- `validateStoryImageFileClient(file: File): string | null` — enforces `STORY_IMAGE_MIME_TYPES` (`image/jpeg`, `image/png`, `image/webp` — rejects GIF) and `0 < file.size <= LIMITS.STORY_IMAGE_MAX_BYTES` (4 MB).
- `uploadStoryImage(file: File, fetchImpl?: typeof fetch): Promise<UploadedPostImage>` — posts single file with `purpose: 'STORY_IMAGE'` to `POST /api/uploads`.

### New UI Component Interfaces (`apps/web/src/components/stories/`)
- `StoryTray` (`story-tray.tsx`): `{ currentUser, initialFeed: StoryFeedResponseDto }` — manages local feed state, opens `<StoryCreatorDialog />` and `<StoryViewer />`, handles optimistic updates on create/view/delete.
- `StoryCreatorDialog` (`story-creator-dialog.tsx`): `{ open, onOpenChange, ownActiveCount, maxActiveStories, hasOwnStories, onStoryCreated, onOpenOwnStories }`
- `StoryViewer` (`story-viewer.tsx`): `{ groups: StoryGroupDto[], initialGroupIndex: number, initialStoryIndex?: number, onClose: () => void, onStoryViewed?: (storyId: string, authorId: string) => void, onStoryDeleted?: (storyId: string, authorId: string, activeCount: number) => void, renderFooter?: ... }`
- `StoryViewersSheet` (`story-viewers-sheet.tsx`): author-only viewer list panel fetching `GET /api/stories/[id]/views`.
- `StoryDeepLinkView` (`story-deep-link-view.tsx`): client host for `/stories/[id]` active slideshow + close navigation fallback.
- `StoryStateCard` (`story-state-card.tsx`): reusable clean fallback card for `"Story expired"` and `"Story unavailable"` states.

---

## 5. Edge Cases, Error Handling & Security

- **Privacy & Error Non-Leakage:** On `/stories/[id]`, `403` (`PRIVATE` owned by another user) and `404` both display a neutral `"Story unavailable"` message without revealing author identity, visibility setting, or content.
- **Unauthenticated Access:** `/stories/[id]` calls `requirePageSession` (redirecting to `/login?next=/stories/[id]`); no story content or Open Graph tags are ever rendered to crawlers or unauthenticated users (`NOINDEX_ROBOTS` + `robots.txt` disallow `/stories`).
- **XSS Prevention:** All text story content and author names render strictly via React text interpolation (never `dangerouslySetInnerHTML`); image URLs come strictly from server-validated Cloudinary URLs.
- **Timer & Race Safety:**
  - Clearing/resetting playback timers cleanly on story change, pause, unmount, or deletion prevents phantom double-advances.
  - Deleting the currently playing story while the timer is active immediately cancels the timer and transitions cleanly to the next story or closes the viewer.
  - Pressing-and-holding to pause ignores quick clicks (<150ms) so tap-to-navigate on mobile still feels crisp and responsive.
  - View-recording requests (`POST /api/stories/[id]/view`) are deduplicated per story ID in a `Set` ref and silently tolerate transient failures without interrupting playback.
- **Image Upload Edge Cases:** Selecting an invalid file (GIF, >4 MB, empty file) shows an immediate inline error without invoking `/api/uploads`; replacing a staged image or closing the creator dialog cleanly resets staged state; double-clicking `"Share story"` is prevented by in-flight submission disabling.
- **Concurrent 3-Story Cap:** If a user opens two tabs and hits the 3-story cap on the second tab, the creator surfaces the backend `409` error message clearly and updates its active count.
- **Empty Tray State:** When neither the user nor their friends/followed accounts have active stories, `<StoryTray />` still renders the `"Create story"` card cleanly alongside a subtle, uncluttered prompt (no broken empty scroll bar).

---

## 6. Acceptance Criteria
- [ ] **AC-1:** `/feed` SSR-hydrates active stories via `listStoryFeed` and renders `<StoryTray />` directly below `<PostComposer />` with the `"Create story"` card (user photo + centered overlapping primary `+` button), `"Your story"` card when active, and grouped user story cards ordered unseen-first newest-first then seen newest-first matching `docs/design/references/stories-my-day-reference.jpg`.
- [ ] **AC-2:** Users can create an **Image-only story** (`<= 4 MB`, JPEG/PNG/WebP only; GIF rejected) via `POST /api/uploads` (`purpose: 'STORY_IMAGE'`) + `POST /api/stories` with zero caption or text overlay inputs.
- [ ] **AC-3:** Users can create a **Text story** (`<= 280` chars) with any of the **exact 3 background presets** (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`) and selectable `PUBLIC` vs `PRIVATE` visibility, with prominent readable typography across Light and Dark modes.
- [ ] **AC-4:** When a user already has **3 active stories**, the Story Creator blocks creating another story with a clear limit notice (and handles backend `409` gracefully) until a story expires or is deleted.
- [ ] **AC-5:** Multiple active stories from the same user group into **one** tray card and play sequentially in `<StoryViewer />` with 5-second top segmented progress bars, automatic advancement across stories and user groups, pause/resume (button, hold, `Space`), prev/next navigation (tap zones, desktop arrows, keyboard), and author avatar/name display on both desktop and mobile viewports.
- [ ] **AC-6:** Viewing a story records the view via `POST /api/stories/[id]/view` and updates the tray card's seen/ring state immediately; authors can open the Viewers list (`GET /api/stories/[id]/views`) and manually delete active stories (`DELETE /api/stories/[id]`), immediately freeing a slot.
- [ ] **AC-7:** Dedicated `/stories/[id]` deep-link route requires authentication, emits `noindex, nofollow` (and `/robots.txt` disallows `/stories`), launches the slideshow at the requested story when active & permitted, and renders proper `"Story expired"` (`410`) and `"Story unavailable"` (`403`/`404`) fallback states.
- [ ] **AC-8:** Automated unit & component tests (Vitest + Testing Library) verify client story image validation, `<StoryTray />` grouping/ordering, `<StoryCreatorDialog />` image/text modes & 3-story cap, `<StoryViewer />` 5s slideshow/pause/navigation/viewers/delete, `/stories/[id]` states, and `/robots.txt` disallowing `/stories`, and `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pnpm build` pass cleanly.

---

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
