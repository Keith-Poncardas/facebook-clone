<!-- Generated from docs/roadmap/roadmap.yaml by 'atool roadmap render'. Do not hand-edit statuses. -->

# Development Roadmap

- **Roadmap Status:** `approved` (v2)
- **Progress:** 17/17 specifications implemented (100%)

| Status | Count |
|---|---:|
| IMPLEMENTED | 17 |
| IN PROGRESS | 0 |
| PLANNED | 0 |
| BLOCKED | 0 |
| SUPERSEDED | 0 |

## Overview

```text
PHASE-1 — Monorepo Foundation, Data Layer & Core Infrastructure  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P1-S1 — Monorepo Workspace, Next.js App & Testing Harness
    [IMPLEMENTED] P1-S2 — PostgreSQL Drizzle Schema, Constraints & Extensions
    [IMPLEMENTED] P1-S3 — Redis Client, Rate Limiter & Shared Security Utilities

PHASE-2 — Authentication, Profiles, Theme & App Shell  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P2-S1 — Better Auth (Email/Password & Google OAuth) & Session Security
    [IMPLEMENTED] P2-S2 — Mobile-First & Desktop Responsive Shell + Light/Dark Theme
    [IMPLEMENTED] P2-S3 — Server-Validated Cloudinary Upload Pipeline (media_assets)
    [IMPLEMENTED] P2-S4 — User Profiles, Avatar Management & Hybrid Account Deletion

PHASE-3 — Social Graph, Posts, Newsfeed & Discovery  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P3-S1 — Separate Friends & Following Systems
    [IMPLEMENTED] P3-S2 — Posts CRUD, Visibility Enforcement, Photo Grid & Post Details
    [IMPLEMENTED] P3-S3 — Cursor-Paginated Newsfeed, Post Likes & In-App Repost/Quote-Share
    [IMPLEMENTED] P3-S4 — User & Public Post Search + Discover People

PHASE-4 — Nested Comments & Reply Management  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P4-S1 — 3-Level Nested Comments, Likes, Soft-Delete & Subtree Reply-Locking

PHASE-5 — Real-Time Infrastructure, Messaging & Notifications  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P5-S1 — Node.js + Socket.IO Realtime Service, Auth Tokens & Redis Pub/Sub Bridge
    [IMPLEMENTED] P5-S2 — Real-Time Text-Only Direct & Group Messaging
    [IMPLEMENTED] P5-S3 — Real-Time In-App Notification System

PHASE-6 — SEO Optimization, Security Hardening & Production Readiness  [STATUS: IMPLEMENTED]
    [IMPLEMENTED] P6-S1 — Dynamic SEO Metadata, Open Graph, Canonical URLs, Sitemap & Robots
    [IMPLEMENTED] P6-S2 — E2E Regression Suite, Security Verification & Production Readiness

```

## Phase Details

### PHASE-1 — Monorepo Foundation, Data Layer & Core Infrastructure (`IMPLEMENTED`)
**Milestone:** Working pnpm monorepo, complete PostgreSQL/Drizzle schema, Redis & security utilities, and automated test harnesses ready

#### `[IMPLEMENTED]` P1-S1: Monorepo Workspace, Next.js App & Testing Harness
- **Objective:** Establish the pnpm workspace layout, Next.js App Router + Tailwind CSS + shadcn/ui baseline, Zod-validated environment configuration, security headers, and automated testing harnesses.
- **Depends on:** None
- **Completed at:** `2026-12-01T16:22:26Z`
- **Acceptance Criteria:**
  - [x] pnpm install, typecheck, lint, build, and baseline Vitest/Playwright smoke tests pass cleanly
  - [x] Next.js responses include configured security headers on all routes
  - [x] Missing required environment variables fail fast with clear Zod validation errors

#### `[IMPLEMENTED]` P1-S2: PostgreSQL Drizzle Schema, Constraints & Extensions
- **Objective:** Implement the complete 15-table Drizzle ORM relational schema, UUIDv7 primary keys, integrity constraints, pg_trgm search indexes, and Neon/local PostgreSQL client factory in packages/db.
- **Depends on:** P1-S1
- **Completed at:** `2026-12-01T16:47:34Z`
- **Acceptance Criteria:**
  - [x] Drizzle migrations apply cleanly to a fresh PostgreSQL database with pg_trgm enabled
  - [x] Database constraints reject invalid comment depth (>3), self-follows, self-notifications, oversized media_assets byte sizes, and duplicate friendship pairs
  - [x] Seed script populates realistic local development data idempotently

#### `[IMPLEMENTED]` P1-S3: Redis Client, Rate Limiter & Shared Security Utilities
- **Objective:** Build the TLS-capable Redis client, reusable Redis-backed rate limiter, shared Zod domain contracts, CSRF/origin validation helpers, and sanitized error handling utilities.
- **Depends on:** P1-S1
- **Completed at:** `2026-12-01T17:19:32Z`
- **Acceptance Criteria:**
  - [x] Rate limiter enforces configured thresholds and returns HTTP 429 with Retry-After headers
  - [x] Error handler returns consistent sanitized JSON payloads without leaking stack traces or SQL details
  - [x] Unit and integration tests verify Redis wrapper, rate limiter, and shared Zod cap schemas

### PHASE-2 — Authentication, Profiles, Theme & App Shell (`IMPLEMENTED`)
**Milestone:** Users can sign up/in securely, navigate the mobile-first & desktop Light/Dark shell, upload Cloudinary images, and manage profiles and account deletion

#### `[IMPLEMENTED]` P2-S1: Better Auth (Email/Password & Google OAuth) & Session Security
- **Objective:** Implement secure authentication and session management using Better Auth with the Drizzle adapter, Redis secondary session caching, Email + Password, and Google OAuth.
- **Depends on:** P1-S2, P1-S3
- **Completed at:** `2026-12-02T03:10:27Z`
- **Acceptance Criteria:**
  - [x] Users can register, sign in, and sign out with Email + Password (passwords hashed securely; cookies HttpOnly and SameSite=Lax)
  - [x] Google OAuth sign-in creates a user with a unique URL-safe handle when no account exists
  - [x] Unauthenticated requests to protected APIs return HTTP 401 and protected pages redirect cleanly to sign-in
  - [x] Brute-force login attempts are throttled via Redis rate limiting

#### `[IMPLEMENTED]` P2-S2: Mobile-First & Desktop Responsive Shell + Light/Dark Theme
- **Objective:** Build the Facebook-inspired responsive application shell with distinct mobile and desktop layouts and persistent Light/Dark/System theme switching.
- **Depends on:** P2-S1
- **Completed at:** `2026-12-02T03:47:15Z`
- **Acceptance Criteria:**
  - [x] Mobile viewport renders mobile-first bottom/drawer navigation and touch-friendly controls without horizontal overflow
  - [x] Desktop viewport renders top navbar and balanced multi-column sidebar layout
  - [x] Switching between Light and Dark Mode persists across full page reloads and new sessions without theme flash

#### `[IMPLEMENTED]` P2-S3: Server-Validated Cloudinary Upload Pipeline (media_assets)
- **Objective:** Implement the Vercel-compatible single-file image upload endpoint with strict server-side MIME + magic-byte validation, Cloudinary signed storage, and media_assets ownership tracking.
- **Depends on:** P2-S1
- **Completed at:** `2026-12-02T04:21:11Z`
- **Acceptance Criteria:**
  - [x] Valid post images (<=4 MB) and avatars (<=2 MB) upload to Cloudinary and return a media_assets record owned by the caller
  - [x] Spoofed files (e.g., executable or HTML renamed to .jpg), GIF avatars, and files exceeding size caps are rejected server-side before Cloudinary is called
  - [x] Cloudinary API credentials are never bundled or leaked to client code

#### `[IMPLEMENTED]` P2-S4: User Profiles, Avatar Management & Hybrid Account Deletion
- **Objective:** Deliver public/authenticated user profile pages, account/profile editing (including 30-day username cooldown), avatar updates, and transactional Hybrid Delete + Anonymize account deletion.
- **Depends on:** P2-S2, P2-S3
- **Completed at:** `2026-12-02T04:58:15Z`
- **Acceptance Criteria:**
  - [x] Public /u/[username] HTML and API responses never include private fields such as email or auth provider data
  - [x] Username changes enforce the 30-day cooldown and old /u/[old-username] URLs return HTTP 404
  - [x] Account deletion rejects unverified requests without re-authentication, revokes all sessions immediately, deletes personal data/posts/leaf comments/Cloudinary assets, and anonymizes parent comments with replies and sent chat messages

### PHASE-3 — Social Graph, Posts, Newsfeed & Discovery (`IMPLEMENTED`)
**Milestone:** Users can manage independent Friends and Following relationships, publish/edit/like/share posts with photo grids, browse their newsfeed, and search users and public posts

#### `[IMPLEMENTED]` P3-S1: Separate Friends & Following Systems
- **Objective:** Implement mutual friendships (requests, accept/reject, cancel, unfriend, atomic reciprocal auto-accept) and strictly independent one-way following relationships.
- **Depends on:** P2-S4
- **Completed at:** `2026-12-02T05:36:20Z`
- **Acceptance Criteria:**
  - [x] Accepting a friend request creates a mutual friendship without creating or modifying any follows rows
  - [x] Unfollowing a friend leaves the friendship intact, and unfriending leaves any follow relationship intact
  - [x] Simultaneous reciprocal friend requests atomically resolve into an ACCEPTED friendship without duplicate rows

#### `[IMPLEMENTED]` P3-S2: Posts CRUD, Visibility Enforcement, Photo Grid & Post Details
- **Objective:** Deliver post creation, editing, deletion, up-to-4-image photo grid rendering, strict per-post visibility enforcement, and dedicated post detail pages.
- **Depends on:** P3-S1, P2-S3
- **Completed at:** `2026-12-02T06:42:11Z`
- **Acceptance Criteria:**
  - [x] Non-authors receive HTTP 403 when attempting to edit or delete another user's post
  - [x] FRIENDS posts are accessible only to the author and accepted friends; ONLY_ME posts are accessible only to the author; unauthenticated visitors see PUBLIC posts only
  - [x] Editing a post to remove images or deleting a post removes the DB records and triggers best-effort Cloudinary cleanup
  - [x] Attempting to attach another user's media_assets ID is rejected with HTTP 403

#### `[IMPLEMENTED]` P3-S3: Cursor-Paginated Newsfeed, Post Likes & In-App Repost/Quote-Share
- **Objective:** Build the reverse-chronological cursor-paginated newsfeed, binary post Like/Unlike toggle, and in-app Repost/Quote-Share with copy-link sharing.
- **Depends on:** P3-S2
- **Completed at:** `2026-12-02T07:34:32Z`
- **Acceptance Criteria:**
  - [x] Feed displays own posts (all visibilities), friends' PUBLIC and FRIENDS posts, and followed non-friends' PUBLIC posts only, with zero duplicate or skipped items across cursor pages
  - [x] Users can like and unlike posts idempotently with accurate like counts and no N+1 queries
  - [x] Only PUBLIC posts can be reshared in-app (non-public share attempts return HTTP 403); deleting an original post or changing its visibility to FRIENDS/ONLY_ME renders "Post unavailable" in the shared card

#### `[IMPLEMENTED]` P3-S4: User & Public Post Search + Discover People
- **Objective:** Provide lightweight PostgreSQL pg_trgm search across users and PUBLIC posts plus a Discover People directory to help users build their network.
- **Depends on:** P3-S3
- **Completed at:** `2026-12-02T08:48:59Z`
- **Acceptance Criteria:**
  - [x] User search matches partial display names and usernames without exposing private email addresses
  - [x] Post search returns matching PUBLIC posts only and never leaks FRIENDS or ONLY_ME posts
  - [x] Discover People displays suggested accounts with working Add Friend and Follow buttons

### PHASE-4 — Nested Comments & Reply Management (`IMPLEMENTED`)
**Milestone:** Complete 3-level nested comment system with likes, post/comment author deletion, and frontend + backend subtree reply-locking

#### `[IMPLEMENTED]` P4-S1: 3-Level Nested Comments, Likes, Soft-Delete & Subtree Reply-Locking
- **Objective:** Implement nested comments (up to 3 levels), comment likes, edit/delete rules, and comment-author reply disabling enforced across the entire descendant subtree on both frontend and backend.
- **Depends on:** P3-S2
- **Completed at:** `2026-12-02T09:40:48Z`
- **Acceptance Criteria:**
  - [x] Comments nest cleanly up to 3 levels and replies triggered on a level-3 comment attach at level 3 under the same parent
  - [x] When a comment author sets repliesDisabled=true, other users are blocked from replying to that comment AND any of its descendant replies in both the UI and backend API (HTTP 403), while the author can still reply or re-enable
  - [x] Deleting a leaf comment removes it completely; deleting a parent comment with active replies replaces it with "[Comment deleted]" while preserving child replies
  - [x] Both comment authors and the post author can delete comments; unauthorized users receive HTTP 403

### PHASE-5 — Real-Time Infrastructure, Messaging & Notifications (`IMPLEMENTED`)
**Milestone:** Dedicated Socket.IO realtime service bridged via Redis Pub/Sub powering live text-only direct/group messaging and 8-event real-time notifications

#### `[IMPLEMENTED]` P5-S1: Node.js + Socket.IO Realtime Service, Auth Tokens & Redis Pub/Sub Bridge
- **Objective:** Build the standalone Node.js + Socket.IO service (apps/realtime), short-lived signed WebSocket auth token minting in apps/web, Redis Pub/Sub event/control channels, online presence, and typing indicator plumbing.
- **Depends on:** P2-S1, P1-S3
- **Completed at:** `2026-12-02T10:19:17Z`
- **Acceptance Criteria:**
  - [x] Socket.IO rejects connections without a valid unexpired token minted by apps/web
  - [x] Publishing rt:control:evict immediately removes target user sockets from the specified conversation room
  - [x] Publishing rt:control:disconnect immediately terminates all active sockets for the deleted/logged-out user
  - [x] Online presence and typing events propagate in real time without touching PostgreSQL

#### `[IMPLEMENTED]` P5-S2: Real-Time Text-Only Direct & Group Messaging
- **Objective:** Deliver Messenger-like 1-on-1 and group text messaging via the unified apps/web write path and live Socket.IO fan-out, including group admin controls, unread badges, presence, and typing indicators.
- **Depends on:** P5-S1, P2-S4
- **Completed at:** `2026-12-02T12:46:23Z`
- **Acceptance Criteria:**
  - [x] Messages sent in 1-on-1 or group chats appear in other participants' open browsers in real time without page refresh
  - [x] Non-participants cannot view history, join rooms, or send messages (HTTP 403); removed group members are evicted from live updates immediately
  - [x] Leaving a group as the sole admin transfers ADMIN to the oldest remaining member; leaving as the last member deletes the empty group
  - [x] Messaging strictly rejects file/attachment payloads and enforces the 2,000-character text limit

#### `[IMPLEMENTED]` P5-S3: Real-Time In-App Notification System
- **Objective:** Implement the persisted and real-time 8-event in-app notification system with self-suppression, toggle-spam deduplication, unread badges, and read/unread management.
- **Depends on:** P5-S1, P3-S3, P4-S1
- **Completed at:** `2026-12-03T02:51:38Z`
- **Acceptance Criteria:**
  - [x] All 8 social triggers persist notifications and push live updates to online recipients without page refresh
  - [x] Self-triggered actions never generate notifications, and chat messages do not create bell notifications
  - [x] Repeatedly toggling Like/Unlike or Follow/Unfollow does not produce duplicate spam notifications
  - [x] Marking single or all notifications as read updates PostgreSQL, invalidates the Redis unread cache, and syncs the UI badge

### PHASE-6 — SEO Optimization, Security Hardening & Production Readiness (`IMPLEMENTED`)
**Milestone:** Search-engine-optimized public pages, verified security posture, and full E2E regression coverage ready for production deployment

#### `[IMPLEMENTED]` P6-S1: Dynamic SEO Metadata, Open Graph, Canonical URLs, Sitemap & Robots
- **Objective:** Implement full SEO metadata, Open Graph social cards, semantic HTML, canonical URLs, dynamic robots.txt, and dynamic sitemap.xml while strictly preventing private data indexing.
- **Depends on:** P3-S2, P2-S4
- **Completed at:** `2026-12-03T03:20:11Z`
- **Acceptance Criteria:**
  - [x] Public profile pages and PUBLIC post pages render accurate SSR title, meta description, Open Graph tags, and canonical URLs without exposing user emails
  - [x] Non-public posts (FRIENDS/ONLY_ME) and authenticated routes (/feed, /messages, /notifications, /settings) emit noindex, nofollow and never appear in sitemap.xml
  - [x] robots.txt explicitly disallows /feed, /messages, /notifications, /settings, /api, and /auth while referencing sitemap.xml

#### `[IMPLEMENTED]` P6-S2: E2E Regression Suite, Security Verification & Production Readiness
- **Objective:** Execute comprehensive end-to-end Playwright regression tests across mobile and desktop viewports, verify all security controls, and finalize production deployment documentation for Vercel, Neon, Redis, Cloudinary, and apps/realtime.
- **Depends on:** P3-S4, P5-S2, P5-S3, P6-S1
- **Completed at:** `2026-12-03T03:57:02Z`
- **Acceptance Criteria:**
  - [x] Full Vitest, Testing Library, and Playwright E2E suites pass across both mobile and desktop viewports
  - [x] Automated security tests confirm authorization isolation, magic-byte upload checks, subtree reply-lock enforcement, and private-data exclusion from crawlers
  - [x] Production build succeeds cleanly for both apps/web and apps/realtime with documented environment configuration
