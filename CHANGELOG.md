# Changelog

All notable changes to **SocialBook (`facebook-clone`)** are documented in this file.
This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`) in lockstep across all workspace packages (`facebook-clone`, `@repo/web`, `@repo/realtime`, `@repo/db`, `@repo/shared`).

## [v1.2.0] - 2026-12-04

### Features
- **navigation:** add native nextjs-toploader top progress bar (FEAT-005, FIX-003) (`d2257ec`)

### Other Changes
- **tooling:** commit remaining atool sync outputs (`a2dcc4b`)
- **git:** align gitflow development branch and lockstep version files (`21ce5e4`)
- merge: integrate feat/FEAT-005-global-top-navigation-indeterminate-progress-bar into development (`e369284`)
- **tooling:** upgrade atool core skills and git workflow configuration (`d1d3ba7`)

## [1.1.1] - 2026-12-04

Production hotfix (`FIX-001`) removing the obsolete development landing page at `/` and making `/` the primary Facebook-style Newsfeed entry point of SocialBook.

### Fixed
- **Root Route (`/`) as Primary Application Entry:** Replaced the static development landing page in `apps/web/src/app/page.tsx` with the dynamic (`force-dynamic`), `noindex, nofollow` authenticated Newsfeed Server Component guarded by `requirePageSession('/')`.
- **Clean Unauthenticated Redirects & Auth Flows:** Updated `sanitizeCallbackUrl` and `requirePageSession` in `apps/web/src/lib/auth-guards.ts` to default to `'/'` and redirect unauthenticated `/` visitors cleanly to `/auth/sign-in` (omitting redundant `?callbackUrl=%2F`), while preserving `?callbackUrl=...` for all other protected routes. Updated `/auth/sign-in`, `/auth/sign-up`, and auth forms to redirect authenticated users to `/`.
- **Legacy `/feed` Permanent Redirect:** Replaced `apps/web/src/app/feed/page.tsx` with a `308` permanent redirect (`permanentRedirect('/')`) carrying `NOINDEX_ROBOTS` so existing bookmarks and external links transition seamlessly.
- **Navigation & Internal Links:** Updated `AppShell` brand links, `NAV_ITEMS` (`Home` / `Feed` with exact `/` active matching), `PublicHeader` brand link (`prefetch={false}`), and Stories close/back links to consistently target `/`.
- **SEO & Sitemap Alignment:** Removed unused `buildHomeMetadata()` from `apps/web/src/lib/seo.ts` and removed `/` from `apps/web/src/lib/sitemap.ts` so `/sitemap.xml` indexes only public `/u/[username]` profiles and `PUBLIC` `/posts/[id]` pages while `/robots.txt` keeps `Allow: /` and all private/auth/legacy disallow rules.

## [1.1.0] - 2026-12-04

Feature release completing **`PHASE-7` — Stories (My Day), Chat Snapshots & Story Indicators** (`FEAT-001`–`FEAT-004`, 21/21 specifications implemented).

### Added
- **Stories Data Model, `STORY_IMAGE` Uploads & Core APIs (`FEAT-001`):**
  - Added Drizzle schema and SQL migration (`0002_stories_my_day.sql`) for `stories`, `story_reactions`, and `story_views` with strict `IMAGE` vs `TEXT` CHECK constraints, composite PKs, and composite query indexes (`stories_author_expires_created_idx`, `stories_expires_vis_author_idx`).
  - Expanded `/api/uploads` with `purpose: 'STORY_IMAGE'` (`<= 4 MB`, strictly `image/jpeg`, `image/png`, `image/webp`; GIF rejected server-side via magic-byte inspection).
  - Implemented core authenticated Stories APIs (`/api/stories`, `/feed`, `/users/[username]`, `/[id]`, `/[id]/view`, `/[id]/views`) with transactional `FOR UPDATE` locking enforcing max 3 active non-expired stories under concurrency, 24-hour auto-expiry filtering, strict backend `PUBLIC` vs author-only `PRIVATE` authorization, early author deletion with best-effort Cloudinary cleanup, and Hybrid Account Deletion cleanup.
- **Newsfeed Story Tray, Creator & Slideshow Viewer UI (`FEAT-002`):**
  - Built the Facebook-inspired Newsfeed Story Tray below the post composer (`Create story` card → `Your story` → unseen groups newest-first → seen groups).
  - Built the Story Creator supporting Image-only stories (zero captions/overlays) and Text stories (`<= 280` chars) with 3 high-contrast gradient styles (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`) and live active slot enforcement (`3/3` cap).
  - Built the responsive desktop & mobile 5-second auto-advancing Slideshow Viewer with top progress segments, pause/resume, story/user navigation, author viewer counts & viewer list, early delete confirmation, and authenticated `/stories/[id]` deep-link route (`noindex, nofollow` + `/robots.txt` disallow).
- **Story Heart Reactions, Messenger Reply Snapshots & Notifications (`FEAT-003`):**
  - Added per-story non-self Heart toggle (`POST /api/stories/[id]/heart`) with composite-PK duplicate prevention and deduplicated real-time `STORY_HEART` notifications linking to `/stories/[storyId]`.
  - Added direct Story Replies (`POST /api/stories/[id]/reply`) auto-creating or reusing existing 1-on-1 `DIRECT` Messenger conversations (`messages.story_id` + `has_story_snapshot`) with retry-safe idempotency, live `rt:events:message` delivery, and `STORY_REPLY` notifications linking to `/messages?c=[conversationId]`.
  - Built native clickable Messenger story snapshot cards (`IMAGE` & `TEXT`) with batched zero-N+1 hydration and deterministic `"Story expired"` vs `"Story unavailable"` fallback states.
- **Visibility-Aware Story Ring Avatar Indicators & 16-Scenario E2E Suite (`FEAT-004`):**
  - Extended shared `<Avatar />` with `storyRing` (`'none' | 'unseen' | 'seen'`) and `storyRingTone` (`'default' | 'on-media'`), built reusable interactive `<StoryAvatar />` overlay triggers, and rolled out visibility-aware story rings via single batched `getStoryRingStatusMap` queries (zero N+1) across Story Tray, Profiles (`/u/[username]`, keeping shared Redis public profile cache viewer-agnostic), Messenger list & chat panel header, Contacts, Feed/Posts/Shared Posts/Comments, Search/Discover/Friends/Follows, and Notifications.
  - Added comprehensive desktop & mobile Playwright E2E regression suite (`apps/web/e2e/stories.spec.ts`) and PostgreSQL ring-hydration integration tests verifying all 16 Stories acceptance scenarios.

## [1.0.1] - 2026-12-03

Production hotfix resolving stale Next.js Client Router Cache snapshots on authenticated navigation, unread notification badge snap-back, and delayed/stale Messenger sidebar previews and read state.

### Fixed
- **System-Wide Dynamic Route Freshness:** Disabled `prefetch` on all dynamic authenticated navigation links (`nav-items.ts`, `AppShell` brand links) and configured `experimental.staleTimes.dynamic = 0` in `next.config.ts` so client-side navigation to `/notifications`, `/messages`, `/feed`, `/friends`, `/search`, and `/settings` always fetches fresh SSR payloads instead of stale prefetched snapshots.
- **Notification Read & Badge Synchronization:** Added a user-scoped client `unread-badge-store` bridged across SPA route transitions, `cache: 'no-store'` background reconciliation on recent realtime arrival / tab visibility / bfcache restore / Socket.IO reconnect, and a brief awaited `PATCH /api/notifications/[id]/read` (`keepalive: true`, capped at 400ms) on unread notification click so badge counts update reliably without snapping back.
- **Real-Time Messenger Preview, Thread Freshness & Read State:**
  - Extended `SOCKET_EVENTS.MESSAGE_UNREAD` (`packages/shared` + `apps/realtime` `pubsub-bridge.ts`) with optional live preview fields (`body`, `senderName`, `senderUsername`, `senderImage`) and fanned out `CONVERSATION_READ` to both `conv:<id>` and `user:<userId>` for cross-tab and sidebar read synchronization.
  - Updated `MessengerView` to immediately update left-sidebar latest message previews on `message:unread`, optimistically clear `unreadCount` at 0ms when selecting a conversation, persist `POST /api/conversations/[id]/read` with `keepalive: true`, always fetch fresh messages (`cache: 'no-store'`) when reopening conversations, and eliminate the `loadedMessagesMap` effect dependency that caused spurious Socket.IO room leave/rejoin cycles.

## [1.0.0] - 2026-12-03

Initial production-ready v1.0.0 release completing all 6 roadmap phases (17 specifications).

### Added
- **Monorepo Foundation, Schema & Core Infrastructure (`PHASE-1`: `P1-S1`–`P1-S3`):**
  - Pure `pnpm` workspace monorepo (`apps/web`, `apps/realtime`, `packages/db`, `packages/shared`) with Next.js 16 App Router, React 19, Tailwind CSS v4 + `shadcn/ui`, Zod startup env validation, and Vitest / Testing Library / Playwright harnesses.
  - Complete 15-table Drizzle ORM PostgreSQL schema with UUIDv7 primary keys, CHECK/UNIQUE integrity constraints, `pg_trgm` trigram search indexes, and local `pg` / Neon pooled client factory.
  - TLS-capable Redis wrapper (`@repo/shared/server`), atomic Lua sliding-window rate limiter, CSRF origin validation, structured logger, and centralized sanitized API error handling.
- **Authentication, Responsive Shell, Uploads & Profiles (`PHASE-2`: `P2-S1`–`P2-S4`):**
  - Better Auth Email + Password and Google OAuth with PostgreSQL + Redis session caching, `HttpOnly`/`SameSite=Lax` cookies, brute-force throttling, and server-side guards.
  - Purpose-built mobile-first and desktop 3-column Facebook-inspired `AppShell` with flash-free Light/Dark/System theme persistence.
  - Server-validated single-file Cloudinary image upload pipeline (`POST /api/uploads`) enforcing MIME, magic-byte signatures, byte caps (`<=4 MB` post images, `<=2 MB` avatars), and `media_assets` ownership tracking.
  - Public `/u/[username]` profiles (`PUBLIC_USER_COLUMNS`), `/settings` account management (30-day username cooldown, avatar & password updates), and re-authenticated Hybrid Delete + Anonymize account deletion.
- **Social Graph, Posts, Newsfeed & Discovery (`PHASE-3`: `P3-S1`–`P3-S4`):**
  - Strictly independent mutual Friendships (canonical pair uniqueness + atomic reciprocal auto-accept) and one-way Following systems.
  - Posts CRUD with per-post visibility (`PUBLIC`, `FRIENDS`, `ONLY_ME`), Facebook-style mobile/desktop composer modal, up-to-4-image photo grids, best-effort Cloudinary cleanup, and `/posts/[id]` detail pages.
  - Reverse-chronological cursor-paginated Newsfeed, idempotent post Likes, in-app Repost / Quote-Share of `PUBLIC` posts, Copy Link, and `"Post unavailable"` fallbacks.
  - PostgreSQL `pg_trgm` User & `PUBLIC`-only Post search plus Discover People directory.
- **Nested Comments & Subtree Reply-Locking (`PHASE-4`: `P4-S1`):**
  - 3-level nested comment threads with Messenger/Facebook-style UI, comment likes, leaf hard-delete vs parent `"[Comment deleted]"` soft-delete, comment deep-link focusing/highlighting, and frontend + backend O(1) subtree `repliesDisabled` locking.
- **Real-Time Infrastructure, Messaging & Notifications (`PHASE-5`: `P5-S1`–`P5-S3`):**
  - Standalone Node.js + Socket.IO realtime service (`apps/realtime`) with 60s HMAC WebSocket auth tokens, strict CORS, Redis Pub/Sub event/control channels, online presence heartbeats, and typing indicators.
  - Text-only 1-on-1 direct and group chats (up to 50 members, group admin management, sole-admin auto-transfer, empty-group cleanup, immediate `rt:control:evict` on kick/leave, unread badges).
  - Persisted and real-time 8-event social notification system with self-suppression, toggle-spam deduplication, Redis unread badge caching, notification sound with mute toggle, and full-bleed mobile notifications UI.
- **SEO, Security Hardening & Production Readiness (`PHASE-6`: `P6-S1`–`P6-S2`):**
  - Dynamic SSR `<title>`, meta descriptions, Open Graph (`profile` & `article`) / Twitter cards, canonical URLs (normalizing usernames and stripping `?comment=` params), semantic HTML landmarks, `force-dynamic` `/robots.txt` and indexed `PUBLIC`-only `/sitemap.xml`, and strict `noindex, nofollow` on non-public/authenticated routes.
  - Security hardening (`poweredByHeader: false`, single authoritative Redis auth rate limiter, `PORT` fallback + non-root multi-stage `apps/realtime/Dockerfile`), automated unit/static/E2E security verification suite, full multi-viewport regression suite (34/34 Playwright E2E checks), security verification checklist, and production deployment runbook.
