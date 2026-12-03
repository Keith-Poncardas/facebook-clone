# Changelog

All notable changes to **SocialBook (`facebook-clone`)** are documented in this file.
This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`) in lockstep across all workspace packages (`facebook-clone`, `@repo/web`, `@repo/realtime`, `@repo/db`, `@repo/shared`).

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
