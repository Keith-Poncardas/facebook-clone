# Implementation Plan: FEAT-002 — Story Tray, Creator (Image & 3-Style Text) & Slideshow Viewer UI

## 1. Technical Approach

### Architectural & Module Boundaries
- **Pure Client UI + SSR Integration Layer:** `FEAT-002` consumes the complete backend schema, upload pipeline, and REST APIs delivered in `FEAT-001` (`listStoryFeed`, `getStoryById`, `POST /api/uploads` with `purpose: 'STORY_IMAGE'`, `POST /api/stories`, `DELETE /api/stories/[id]`, `POST /api/stories/[id]/view`, `GET /api/stories/[id]/views`) without modifying database schema or adding redundant endpoints.
- **Zero-Waterfall SSR Hydration on `/feed`:** `apps/web/src/app/feed/page.tsx` fetches `listStoryFeed({ db }, active.user.id)` inside the existing `Promise.all(...)` alongside newsfeed posts, discover people, and unread counts. `NewsfeedView` accepts `initialStoryFeed?: StoryFeedResponseDto` (optional default for backward compatibility with existing `NewsfeedView` unit tests) and mounts `<StoryTray />` directly beneath `<PostComposer />`.
- **Pure State Reducers (`story-preset-utils.ts`):** All optimistic feed transitions (story created → prepend/append into `ownGroup` & increment `ownActiveCount`, story viewed → mark `hasViewed: true` & recalculate `hasUnseen` + re-sort unseen-first/seen-second, story deleted → prune from `ownGroup` & decrement `ownActiveCount`) live in pure, unit-testable functions decoupled from React effects.
- **Deterministic 5-Second Playback Engine (`story-viewer.tsx`):** Instead of brittle CSS-only animations that desync on pause/resume, `<StoryViewer />` tracks elapsed playback milliseconds (`STORY_DURATION_MS = 5000`) via an interval tick (`50ms`) paused cleanly whenever `isPaused`, hold-to-pause, tab hidden (`document.hidden`), Viewers sheet open, or Delete confirmation dialog open. Advancing cancels/resets the clock cleanly with zero ghost advances.
- **Forward Compatibility for `FEAT-003` & `FEAT-004`:**
  - `<StoryViewer />` exposes an optional `renderFooter` extension prop (`({ story, group, isPaused, setPaused }) => ReactNode`) so `FEAT-003` can drop in Heart reactions and the Messenger Reply bar cleanly.
  - Tray-local avatar rings use `ring-primary` (unseen) and `ring-muted-foreground/50` (seen) directly on tray cards in `FEAT-002`; `FEAT-004` will generalize this treatment into the shared `<Avatar />` primitive app-wide.

### UI Design & Component Alignment
- **Visual Reference:** Mirrors [`docs/design/references/stories-my-day-reference.jpg`](file:///c:/Users/keith/OneDrive/Documents/GitHub/facebook-clone/docs/design/references/stories-my-day-reference.jpg) using existing Tailwind CSS v4 + `shadcn/ui` tokens (`bg-card`, `text-card-foreground`, `bg-primary`, `text-primary-foreground`, `border-border`, Light/Dark modes):
  - Portrait ~9:16 rounded (`rounded-xl`) cards (`w-28 h-48 sm:w-32 sm:h-52`) in a horizontal rail (`gap-2.5`).
  - `"Create story"` card: top ~70% user avatar/photo (or styled initials fallback), overlapping circular `bg-primary` `+` badge (`ring-4 ring-card`), bottom ~30% surface with `"Create story"` label (plus subtle `"3/3"` indicator when at cap).
  - `"Your story"` card (when `ownGroup` has `>= 1` active story) and grouped user cards: full-bleed preview thumbnail (image `object-cover` or scaled `STORY_BACKGROUND_PRESETS` text gradient), top-left circular avatar with `ring-2 ring-primary` (unseen) or `ring-2 ring-muted-foreground/50` (seen), bottom gradient scrim (`from-black/80 via-black/25 to-transparent`), and display name (`line-clamp-2`).
  - Desktop horizontal scroll chevron buttons (`hidden sm:inline-flex`) overlaid on the left/right edges when overflow exists; native touch scrolling on mobile.
- **Story Creator Modal (`<StoryCreatorDialog />`):** Built on existing `Dialog` primitives (`apps/web/src/components/ui/dialog.tsx`). Strict separation between **Image Story** (single JPEG/PNG/WebP upload `<= 4 MB`, zero caption/text overlay input) and **Text Story** (`<= 280` chars, live 9:16 preview across the exact 3 `STORY_BACKGROUND_PRESETS`: `OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`). Clear `PUBLIC` vs `PRIVATE` (*Only you*) visibility toggle and 3-active-story cap enforcement.
- **Responsive Slideshow Viewer (`<StoryViewer />`):** Full-screen dark theater (`bg-black/95`) with centered 9:16 portrait stage on desktop (`sm:aspect-[9/16] sm:max-h-[90dvh] sm:rounded-2xl`) and edge-to-edge full-viewport (`h-dvh w-full`) layout on mobile, reusing `formatPostTimestamp` from `apps/web/src/lib/post-types.ts`.
- **Deep-Link & SEO Boundary (`/stories/[id]`):** Server Component enforces `requirePageSession`, exports `dynamic = 'force-dynamic'` and `NOINDEX_ROBOTS` (with `openGraph: null`, `twitter: null`), maps `AppError` `410` → `"Story expired"` and `403`/`404`/`400` → neutral `"Story unavailable"` (zero metadata leakage), and disallows `'/stories'` in `ROBOTS_DISALLOW_PATHS`.

---

## 2. Planned File Changes

### Create
- `apps/web/src/components/stories/story-preset-utils.ts` — `STORY_DURATION_MS`, preset lookup (`getStoryBackgroundPreset`), preview/index selectors, and pure optimistic feed reducers (`applyStoryCreatedToFeed`, `applyStoryViewedToFeed`, `applyStoryDeletedToFeed`).
- `apps/web/src/components/stories/story-state-card.tsx` — Reusable accessible fallback card for `"Story expired"` and `"Story unavailable"` states with link back to `/feed`.
- `apps/web/src/components/stories/story-viewers-sheet.tsx` — Author-only viewer list panel fetching `GET /api/stories/[id]/views` with loading skeleton, empty state, error retry, and profile links.
- `apps/web/src/components/stories/story-viewer.tsx` — Responsive desktop & mobile full-screen Slideshow Story Viewer (5s progress bars, auto-advance across stories & user groups, pause/resume via button/hold/`Space`, tap zones + desktop chevrons + keyboard navigation, auto `POST /api/stories/[id]/view`, author Viewers sheet & manual Delete confirmation, `renderFooter` slot for `FEAT-003`).
- `apps/web/src/components/stories/story-creator-dialog.tsx` — Story Creator modal supporting Image-only upload (no captions/overlays, JPEG/PNG/WebP `<= 4 MB`, no GIF) and 3-preset Text story (`<= 280` chars), `PUBLIC`/`PRIVATE` selector, and 3-active-story cap guard.
- `apps/web/src/components/stories/story-tray.tsx` — Newsfeed horizontal Story Tray matching the reference image, managing creator/viewer modals and optimistic updates.
- `apps/web/src/components/stories/story-deep-link-view.tsx` — Client wrapper hosting `<StoryViewer />` on `/stories/[id]` with safe close navigation and delete fallback.
- `apps/web/src/app/stories/[id]/page.tsx` — Authenticated `force-dynamic`, `noindex, nofollow` deep-link route loading `getStoryById` and rendering active slideshow, expired (`410`), or unavailable (`403`/`404`/`400`) states.
- `apps/web/src/components/stories/__tests__/story-upload-and-utils.test.ts` — Unit tests for `validateStoryImageFileClient`, `uploadStoryImage`, and `story-preset-utils` reducers/selectors.
- `apps/web/src/components/stories/__tests__/stories-ui.test.tsx` — Testing Library component & route tests covering Story Tray, Story Creator, Slideshow Viewer, and `/stories/[id]` page states.

### Modify
- `apps/web/src/lib/upload-client.ts` — Add `validateStoryImageFileClient` and `uploadStoryImage` (`purpose: 'STORY_IMAGE'`, `STORY_IMAGE_MIME_TYPES`, `LIMITS.STORY_IMAGE_MAX_BYTES`).
- `apps/web/src/components/posts/newsfeed-view.tsx` — Add optional `initialStoryFeed?: StoryFeedResponseDto` prop and render `<StoryTray />` directly below `<PostComposer />`.
- `apps/web/src/app/feed/page.tsx` — Fetch `listStoryFeed({ db }, active.user.id)` in `Promise.all` and pass `initialStoryFeed` to `<NewsfeedView />`.
- `apps/web/src/lib/seo.ts` — Add `'/stories'` to `ROBOTS_DISALLOW_PATHS`.
- `apps/web/src/__tests__/seo.test.ts` — Add assertions verifying `/stories/[id]` exports `NOINDEX_ROBOTS` (with null OG/Twitter) and `ROBOTS_DISALLOW_PATHS` includes `'/stories'`.

---

## 3. Data & Migration Plan
None — all required tables (`stories`, `story_views`, `media_assets` `STORY_IMAGE`), constraints, indexes, and Drizzle migration (`0002_stories_my_day.sql`) were delivered and verified in `FEAT-001`.

---

## 4. Verification & Test Strategy

| Spec AC | Automated Test / Verification Coverage |
|---|---|
| **AC-1** (Newsfeed Story Tray placement, SSR hydration, grouping, unseen-first ordering) | `stories-ui.test.tsx` verifies `<StoryTray />` renders `"Create story"`, `"Your story"` (only when active), and one grouped card per user with unseen primary ring vs seen muted ring; verifies `<NewsfeedView />` renders `<StoryTray />` directly below `<PostComposer />`. |
| **AC-2** (Image-only story creation, `<= 4 MB` JPEG/PNG/WebP, GIF rejected, zero captions/overlays) | `story-upload-and-utils.test.ts` verifies `validateStoryImageFileClient` & `uploadStoryImage` reject GIF / >4 MB / empty files and send `purpose: 'STORY_IMAGE'`; `stories-ui.test.tsx` verifies Image mode has zero caption/text inputs and submits `{ type: 'IMAGE', mediaAssetId, visibility }` to `POST /api/stories`. |
| **AC-3** (3-style Text story `<= 280` chars, `PUBLIC` vs `PRIVATE`) | `stories-ui.test.tsx` verifies exactly 3 background preset buttons (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`), 280-char counter/cap, visibility switch (`PUBLIC`/`PRIVATE`), and `POST /api/stories` payload. |
| **AC-4** (3-active-story cap enforcement & 409 handling) | `stories-ui.test.tsx` verifies creator disables publish and displays cap notice + `"View your stories"` when `ownActiveCount >= 3`, and displays server `409` error gracefully on race condition. |
| **AC-5** (Responsive Slideshow Viewer: 5s timer, segmented progress bars, pause/resume, story & user navigation) | `stories-ui.test.tsx` uses `vi.useFakeTimers()` to verify 5-second auto-advance across multiple stories within one user group and across user groups, pause/resume stopping and resuming advancement, prev/next button & keyboard (`ArrowLeft`/`ArrowRight`/`Space`/`Escape`) navigation, and author avatar/name rendering. |
| **AC-6** (View recording, author Viewers list & manual Delete) | `stories-ui.test.tsx` verifies automatic deduplicated `POST /api/stories/[id]/view` updating tray seen state, author-only Viewers drawer fetching `GET /api/stories/[id]/views` (hidden for non-authors), and manual Delete calling `DELETE /api/stories/[id]` and updating active slot count. |
| **AC-7** (`/stories/[id]` deep-link auth, `noindex, nofollow`, `/robots.txt`, expired/unavailable fallbacks) | `stories-ui.test.tsx` tests `/stories/[id]` page rendering for active story, `410` (`"Story expired"`), `403` (`"Story unavailable"`), and `404`/invalid UUID (`"Story unavailable"`); `seo.test.ts` verifies `NOINDEX_ROBOTS` + null OG/Twitter and `ROBOTS_DISALLOW_PATHS` containing `'/stories'`. |
| **AC-8** (Full monorepo verification gate) | Run `atool verify FEAT-002 --json` covering `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pnpm build`. |
