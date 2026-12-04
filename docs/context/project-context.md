---
artifact: project-context
status: approved
version: 7
updated_at: '2026-12-04T07:22:19Z'
---

# Project Context

## 1. Vision & Purpose
Build a functional, secure, maintainable, and production-ready Facebook-like social media platform that replicates Facebook's core social networking experience—newsfeed, posts, comments with nested replies, likes, post sharing, separate friendship and following systems, real-time text messaging (direct and group chats), real-time in-app notifications, user profiles, discovery/search, and account management—without unnecessary complexity or overengineering.

## 2. Problem Statement & Proposed Solution
Deliver a cohesive full-stack social networking web application structured as a clean **pnpm workspace monorepo** combining a **Next.js** web application (deployed on Vercel) with a **separate lightweight Node.js + Socket.IO realtime service** backed by **Redis Pub/Sub**, **Drizzle ORM** over **PostgreSQL** (local PostgreSQL + pgAdmin in dev, Neon PostgreSQL in production), **Better Auth** for authentication/sessions, and **Cloudinary** for server-validated image uploads.

All persistent mutations use a **unified write path in `apps/web`** (one authoritative Better Auth, Zod, and Redis rate-limit layer) and fan out live updates via Redis Pub/Sub to `apps/realtime` for WebSocket delivery, online presence, and typing indicators.

The platform emphasizes security by design, purpose-built mobile-first and desktop layouts (Light & Dark modes via Tailwind CSS + shadcn/ui), SEO optimization for publicly accessible profiles and public posts, mandatory multi-layer automated testing, and a strictly controlled Git workflow (`main`, `development`, `feature/*`, `fix/*`).

## 3. Target Users & Roles
- **Unauthenticated Visitor / Search Engine Crawler:**
  - Can view and index public profile pages (by username: display name, username, avatar, bio, follower/friend counts, and `PUBLIC` posts only) and individual `PUBLIC` post detail pages.
  - Must NEVER see private user fields (email, account settings), `FRIENDS`/`ONLY_ME` posts, newsfeed, messaging, notifications, or friend requests.
- **Authenticated Registered User:**
  - Standard platform member who signs up/in via Email + Password or Google OAuth.
  - Can create/edit/delete/like/share posts, comment and reply with reply-locking controls, delete any comment on their own posts, manage profile & account settings, send/accept/reject/remove friends, follow/unfollow users, search users & public posts, participate in real-time 1-on-1 and group text chats, receive real-time in-app notifications, toggle Light/Dark theme, and securely delete their own account.
- **Group Chat Admin (Contextual Role):**
  - The creator of a group chat becomes its admin (can rename group, add members, remove members). If an admin leaves, admin ownership automatically transfers to the oldest remaining member.
- *(Platform-wide moderation/admin roles and user blocking are explicitly out of scope for v1 and deferred to v2.)*

## 4. Core Features & Business Rules

### 4.1 Authentication & Onboarding
- **Library:** Better Auth with Drizzle ORM adapter and database/Redis-backed sessions.
- **Sign-In Methods (v1):** Email + Password and Google OAuth. (Email verification and forgot-password email flows are deferred beyond v1; no external email service is required in v1. Authenticated users can change their password in account settings.)
- **Usernames / Handles:**
  - Every user has a unique, URL-safe username for SEO-friendly profile URLs (`/u/[username]`).
  - For Google OAuth sign-ups, a unique handle is auto-generated and can be updated later in settings.
  - Username changes are rate-limited to **once per 30 days**; old `/u/[old-username]` URLs return `404 Not Found` (no redirect history table in v1).
- **Realtime Handshake & Eviction:** `apps/web` exposes an authenticated `/api/realtime/token` endpoint that verifies the Better Auth session and mints a short-lived signed WebSocket auth token (60-second TTL, verified statelessly by `apps/realtime` with a shared secret so cross-origin Vercel ↔ realtime connections work cleanly without cross-site cookies). `apps/web` also publishes Redis control events on group member removal and account deletion so `apps/realtime` immediately evicts sockets from affected rooms or force-disconnects the user.

### 4.2 Newsfeed, Posts, Visibility & Sharing
- **Per-Post Visibility:** Every post has an explicit visibility level: `PUBLIC` (default), `FRIENDS`, or `ONLY_ME`.
  - `PUBLIC`: Visible to everyone (including unauthenticated visitors and search engines).
  - `FRIENDS`: Visible only to the author and their accepted friends.
  - `ONLY_ME`: Visible only to the author.
- **Newsfeed Composition:** Reverse-chronological feed using cursor-based pagination, showing:
  - The authenticated user's own posts (all visibilities).
  - Accepted friends' posts (`PUBLIC` and `FRIENDS` visibility).
  - Followed users' posts (`PUBLIC` visibility only, since following does not confer friend status).
- **Post Actions & Domain Limits:**
  - Create posts with text (max **5,000 characters**) and/or up to **4 uploaded images** (displayed in a Facebook-style photo grid). Posts must contain non-empty text, at least 1 image, or a shared post reference.
  - **Edit own posts:** Authors can edit post text, change visibility (`PUBLIC` / `FRIENDS` / `ONLY_ME`), and add or remove images (up to 4 total; removed images are deleted from Cloudinary). Changing visibility from `PUBLIC` to `FRIENDS`/`ONLY_ME` immediately restricts access and causes any existing reshared cards to render `"Post unavailable"`.
  - **Delete own posts:** Server-side ownership enforcement; deletes associated Cloudinary assets.
  - **Likes:** Simple binary Like / Unlike toggle on posts (no multi-reaction types in v1).
  - **Sharing:** In-app **Repost / Quote-Share** onto the user's own feed with optional commentary (max 5,000 chars), PLUS **Copy Shareable Link**. Only `PUBLIC` posts can be reshared in-app. If an original post is later deleted or changed to non-public, the embedded share card gracefully displays `"Post unavailable"`.
  - View dedicated post detail pages (`/posts/[id]`) with full like count, share count, and comment threads.

### 4.3 Comments & Nested Replies
- Users can comment on posts they are authorized to view (max **2,000 characters**), reply to existing comments, like/unlike comments (simple Like/Unlike toggle), and edit/delete their own comments.
- **Nesting Depth:** Up to **3 nesting levels** (`top-level comment` → `reply` → `reply-to-reply`; replies triggered on a level-3 comment attach at level 3 within the same parent thread).
- **Reply Management (Frontend + Backend Enforced):**
  - Comment authors can toggle `repliesDisabled` (disable/enable replies) on their own comments.
  - When `repliesDisabled` is enabled on a comment, existing replies remain visible (read-only), and **other users are strictly blocked from replying anywhere within that comment's descendant subtree** (i.e., if a Level-1 comment has replies disabled, other users cannot reply to it OR to any of its Level-2/Level-3 children)—enforced in both UI and server-side ancestor checks (`403 Forbidden`).
  - The comment author who disabled replies can still reply or re-enable replies at any time.
- **Deletion Authority & Semantics:**
  - Both the **comment author** and the **post author** (standard Facebook behavior) can delete comments on a post.
  - Deleting a comment with **no replies** hard-deletes it.
  - Deleting a parent comment that **has replies** soft-deletes it (clearing body text and displaying `"[Comment deleted]"` while preserving child replies; replies and likes on the deleted placeholder are disabled).

### 4.4 User Profiles
- Every registered user has a dedicated profile page at an SEO-friendly URL (`/u/[username]`).
- Publicly displays: display name, username, profile picture, bio, join date, follower/following/friend counts, and the user's `PUBLIC` posts (plus `FRIENDS` posts when viewed by an accepted friend, and `ONLY_ME` posts when viewed by the profile owner).
- Private fields (email, auth provider info, account settings) are never exposed on public profile responses or HTML.
- Users can edit their profile info, upload/update their profile picture, view posts, and manage their social connections. *(Cover photos are out of scope per Section 4.10 image upload boundaries.)*

### 4.5 Friends & Following System (Strictly Separate)
- **Friendship (Mutual, Symmetric):**
  - Send friend request, cancel outgoing request, accept or reject incoming request, remove existing friend, view friends list and pending requests.
  - **Concurrency / Race Safety:** Enforce a canonical unique user-pair constraint (`LEAST(user_a, user_b), GREATEST(user_a, user_b)`) on friendship/request rows. If User B sends a friend request to User A while a pending request from User A already exists, the backend atomically auto-accepts them into a friendship.
- **Following (One-Way, Asymmetric):**
  - Follow user, unfollow user, view followers list and following list.
- **Strict Independence:** Friendship and Following are stored in completely separate tables and remain strictly independent—accepting a friend request does **not** auto-follow, and unfollowing does not unfriend.
- *(User blocking is deferred to v2.)*

### 4.6 Search & Discovery
- **User & Public Post Search:** Lightweight search powered by PostgreSQL (`ILIKE` / `pg_trgm` trigram indexes—no external search engine in v1) allowing users to search registered profiles by name/username and search `PUBLIC` posts by text.
- **Discover People:** Simple discovery list/section helping new and existing users find people to friend or follow (preventing an empty-feed dead end).

### 4.7 Messaging System (Real-Time, Text-Only)
- **Direct Messaging (1-on-1):** Any authenticated user can start or continue a direct conversation with another user.
- **Group Chats:** Any authenticated user can create a group chat (max **50 members**), send group messages, and manage the group.
  - **Group Management:** Creator is assigned the `admin` role and can rename the group, add members (up to 50 total), and remove members. Any member can leave the group; if the last admin leaves, admin ownership auto-transfers to the oldest remaining member. If the last member leaves, the group is archived/deleted.
- **Write Path, Real-Time Delivery & UX:**
  - **Unified Write Path:** Sending messages (max **2,000 characters**) and group management mutations are executed via authenticated Next.js API endpoints in `apps/web` (enforcing Zod validation, membership checks, and Redis rate limiting), persisted to PostgreSQL, and published over Redis Pub/Sub to `apps/realtime` for instant WebSocket delivery without page refresh.
  - `apps/realtime` handles Socket.IO room fan-out, **online presence**, and **typing indicators**.
  - Persistent conversation history stored in PostgreSQL with cursor pagination.
  - Includes per-conversation & navigation **unread message badges**.
  - Message editing and message deletion are out of scope for v1.
- **Strict Scope Constraint:** **Text-only messaging** for user-composed messages — no image, video, document, or file attachments in conversations. The sole structured reference permitted on a `DIRECT` message is an optional **story reply snapshot reference** (`story_id` + `has_story_snapshot = true`) created automatically when replying to a Story (see Section 4.13).

### 4.8 Notifications (Real-Time In-App)
- **Full Social Trigger Set:**
  1. Someone likes your post (`POST_LIKE`)
  2. Someone comments on your post (`POST_COMMENT`)
  3. Someone replies to your comment (`COMMENT_REPLY`)
  4. Someone likes your comment (`COMMENT_LIKE`)
  5. Someone shares/reposts your post (`POST_SHARE`)
  6. Someone sends you a friend request (`FRIEND_REQUEST`)
  7. Someone accepts your friend request (`FRIEND_ACCEPT`)
  8. Someone follows you (`NEW_FOLLOWER`)
  9. Someone heart-reacts to your story (`STORY_HEART`) — redirects to `/stories/[storyId]`
  10. Someone replies to your story (`STORY_REPLY`) — redirects to `/messages?c=[conversationId]`
- Self-triggered notifications are suppressed. Standard chat messages use the dedicated Messaging unread badge rather than the Notifications bell, whereas **story replies** create both the 1-on-1 DM message (with subtle story snapshot) and a retry-safe `STORY_REPLY` bell notification.
- **Deduplication / Anti-Spam:** Toggleable notifications (`POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, `FRIEND_REQUEST`, `STORY_HEART`) are deduplicated by `(recipientId, actorId, type, targetId)` so repeated toggle actions do not spam duplicate notifications; `STORY_REPLY` avoids duplicate notifications on repeated requests/retries.
- Persisted in PostgreSQL via `apps/web` and pushed in real time via Redis Pub/Sub → `apps/realtime` when the recipient is online, with unread count badge, read/unread state tracking, mark-as-read, and mark-all-as-read.

### 4.9 Account Management & Data Retention
- Users can edit account information (display name, username [once per 30 days], bio, password for credentials accounts), manage profile/theme preferences, and delete their own account.
- **Account Deletion Policy (Hybrid Delete + Anonymize, Immediate):**
  - Requires explicit re-authentication (password verification or fresh Google OAuth confirmation) plus confirmation prompt.
  - Immediately invalidates all active Better Auth sessions and publishes a force-disconnect event via Redis to terminate active Socket.IO connections for that user.
  - **Hard-Deleted:** User account credentials & OAuth links, personal profile fields (email, bio, avatar), all authored posts & post images, all authored stories (`stories`, `story_reactions`, `story_views`), all Cloudinary assets (profile picture + post images + story images), likes, friendships, friend requests, follows, notifications, and leaf comments (comments with no replies).
  - **Anonymized (to preserve other users' conversations & threads):**
    - Sent chat messages retain their message text with `senderId = NULL` and render as `"Deleted User"`; any chat message whose referenced story was hard-deleted renders `"Story unavailable"` (`storyId = NULL`, `hasStorySnapshot = true`).
    - Parent comments that still have active replies from other users are anonymized to `"[Comment deleted]"` (`authorId = NULL`, body cleared).
    - User is removed from all group chat memberships (auto-transferring admin if they were the sole admin).

### 4.10 Image Uploads (Cloudinary Only, Three Surfaces)
- Strictly limited to **three areas only**:
  1. **Post images:** Up to **4 images per post**; allowed formats JPEG, PNG, WebP, GIF; max **4 MB** per image.
  2. **User profile pictures:** Single avatar image; allowed formats JPEG, PNG, WebP (no GIF); max **2 MB**.
  3. **Story images (`STORY_IMAGE`):** Single image-only upload per Image Story (no captions or text overlays); allowed formats JPEG, PNG, WebP (no GIF); max **4 MB** per image.
- **Vercel-Compatible Single-File Upload Flow & Asset Ownership:**
  - Images are uploaded **one file per request** to a dedicated authenticated Next.js `/api/uploads` endpoint (keeping every request safely below Vercel's 4.5 MB serverless body limit).
  - Uploaded assets are recorded in a `media_assets` table with `ownerId` and nullable `attachedPostId` / `attachedStoryId`. Post create/edit and story create endpoints verify that every referenced asset belongs to the authenticated user and is not already attached elsewhere (preventing cross-user asset hijacking).
  - Cloudinary asset deletions during post edits/deletes, early story deletion, avatar updates, and account deletion run best-effort after DB commit with structured error logging so transient CDN errors never block user data cleanup.
- All uploads are validated **server-side** before touching Cloudinary: strict MIME type check, magic-byte file signature inspection, file size enforcement, and sanitization/re-encoding via Cloudinary transformations. Cloudinary API secrets are never exposed to the client.

### 4.11 Theme Support, Responsive Design & Visual Direction
- **Theme Support:** Light Mode and Dark Mode toggle with persistence across sessions (cookie/localStorage + optional user preference sync, avoiding hydration flash).
- **Mobile-First & Desktop-Tailored UX:** Purpose-built layouts for mobile (bottom/drawer navigation, touch-friendly controls, mobile feed/profile/chat/dialogs) and desktop (top navbar, left/right sidebars, centered feed, split-pane desktop messenger).
- **Visual Direction:** Modern Facebook-inspired clean social UI (familiar blue/neutral Light & Dark palette built with Tailwind CSS + shadcn/ui; final brand name and design tokens established in Phase 4b `/agentic-design`).

### 4.12 SEO Optimization
- Server-rendered public profile pages (`/u/[username]`) and `PUBLIC` post detail pages (`/posts/[id]`) with dynamic `<title>`, meta descriptions, Open Graph metadata, semantic HTML, and canonical URLs.
- Dynamic `robots.txt` (keeping `Allow: /` so crawlers can discover `/u/*` and `/posts/*`, while blocking private/auth/legacy paths `/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/stories`, `/api`, `/auth`) and dynamic `sitemap.xml` (indexing public profiles and `PUBLIC` posts only; `/` is excluded as an authenticated-only Newsfeed route).
- Authenticated-only routes (including the root Newsfeed at `/`, which redirects unauthenticated visitors to `/auth/sign-in`, with legacy `/feed` issuing a `308` permanent redirect to `/`) and non-public content emit `noindex, nofollow` and enforce server-side auth guards so private data is never exposed to crawlers.

### 4.13 Stories (My Day)
- **Visual Reference:** Follows the developer-supplied Facebook Stories layout archived at `docs/design/references/stories-my-day-reference.jpg`, adapted to SocialBook's Tailwind CSS v4 + `shadcn/ui` Light/Dark design system.
- **Visibility & Auth Boundary:**
  - Strictly authenticated users only; all story routes (including `/stories/[id]`) emit `noindex, nofollow` and are never indexed in `sitemap.xml`.
  - Exactly two visibility levels enforced server-side across all APIs, viewers, and avatar rings:
    - **`PUBLIC`:** Visible to all authenticated users (friends and non-friends).
    - **`PRIVATE`:** Strictly author-only; inaccessible to all other users including accepted friends (`403 Forbidden` / excluded from feeds and avatar rings).
- **Creation, Content Types, Limits & Lifecycle:**
  - **Image Stories (`IMAGE`):** Image-only uploads via `POST /api/uploads` (`purpose: 'STORY_IMAGE'`, `<= 4 MB`, JPEG/PNG/WebP only, no GIF); zero captions or text overlays permitted.
  - **Text Stories (`TEXT`):** Text-only up to **280 characters** with exactly **3 curated high-contrast gradient presets** (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`) readable in Light and Dark modes.
  - **Active Cap & Concurrency Safety:** Maximum **3 active non-expired stories** per user at a time, enforced transactionally (`SELECT ... FROM users WHERE id = :authorId FOR UPDATE`) before inserting.
  - **24-Hour Expiration & Early Deletion:** Every story expires automatically at `created_at + 24 hours` (`expires_at`). All active story feeds, viewer queries, and avatar indicators strictly filter `expires_at > now()` even if no cleanup job has run. Expired rows remain in PostgreSQL so linked chat snapshots deterministically display `"Story expired"` vs `"Story unavailable"`. Authors may manually delete active stories early (freeing a slot and triggering best-effort Cloudinary cleanup); published stories are otherwise immutable.
- **Newsfeed Story Tray & Slideshow Viewer:**
  - Placed directly below the Newsfeed post composer (`Create story` card → `Your story` card when active → unseen user groups newest-first → seen user groups newest-first), scoped to the viewer's own stories + accepted friends + followed users' accessible `PUBLIC` stories.
  - Multiple active stories from the same user group into a single card and play sequentially in a responsive desktop/mobile full-screen Slideshow Viewer (**5 seconds** per story, top segmented progress bars, auto-advance, pause/resume, prev/next story & user navigation, author avatar/name, viewer list/count for authors, and `/stories/[id]` deep-link route).
- **Per-Story Heart Reactions, Chat Replies & Notifications:**
  - Non-authors can toggle a single **Heart** reaction per story (`story_reactions` composite PK prevents duplicates), triggering a deduplicated `STORY_HEART` notification over `rt:events:notification` linking to `/stories/[storyId]`.
  - Non-authors can **reply** directly to a story; replies automatically send into (or auto-create) the existing 1-on-1 `DIRECT` conversation (`direct_pair_key`) with `story_id` + `has_story_snapshot = true`, deliver via `rt:events:message` with a subtle clickable Story Snapshot inside Messenger (falling back to `"Story expired"` or `"Story unavailable"` when no longer accessible), and trigger a retry-safe `STORY_REPLY` notification over `rt:events:notification` linking to `/messages?c=[conversationId]`.
- **Application-Wide Visibility-Aware Story Rings:**
  - Reusable Story Ring treatment integrated into `Avatar` across Story Tray, Messenger conversation list & chat header, User Profiles, Newsfeed/Posts/Comments, and Search/Discover using batched queries (zero N+1).
  - Shows a **blue/primary ring** when the target user has `>= 1` accessible active **unseen** story, a subtle muted/gray ring when all accessible active stories have been viewed (`story_views`), and no ring when none are accessible or the viewer is unauthenticated.

## 5. Technology Stack & Architectural Constraints
Use the latest stable versions available at implementation time:

| Technology | Purpose |
|---|---|
| pnpm Workspaces | Monorepo package & workspace management |
| Next.js (App Router) | Full-stack web application & unified write API (Vercel serverless) |
| React | UI development |
| Tailwind CSS + shadcn/ui | Styling, Light/Dark themes, responsive UI components |
| Zod | Shared & server-side schema validation |
| Better Auth | Authentication, sessions, Email/Password + Google OAuth |
| Drizzle ORM | Type-safe PostgreSQL schema, migrations, and queries |
| PostgreSQL + pgAdmin | Local development database and management |
| Neon PostgreSQL | Production serverless PostgreSQL hosting |
| Cloudinary | Image storage, transformation, and CDN delivery |
| Redis | Caching, rate limiting, presence, and Pub/Sub bridge |
| Node.js + Socket.IO | Separate lightweight realtime fan-out, presence & typing service |
| Vitest + Testing Library + Playwright | Unit, integration, component, and E2E/regression testing |

### Monorepo Workspace Layout
- `apps/web` — Next.js App Router web application & authoritative mutation APIs (Vercel).
- `apps/realtime` — Lightweight Node.js + Socket.IO server for WebSocket fan-out, online presence, and typing indicators backed by Redis Pub/Sub.
- `packages/db` — Shared Drizzle ORM schema, migrations, and DB client factory (local `pg` / Neon).
- `packages/shared` — Shared Zod schemas, domain caps/constants, and typed realtime event contracts.

### Engineering & Git Workflow Constraints
- **Simplicity first:** Avoid overengineering and unnecessary abstractions; keep code readable, focused, and DRY only where genuine duplication exists.
- **Mandatory testing:** Every feature must verify happy paths, edge cases, error handling, authorization checks, automated tests (Vitest / Testing Library / Playwright), and regression checks before completion.
- **Git Branching Strategy (Strict Developer Control):**
  - Branches: `main` (production), `development` (integration), `feature/<feature-name>`, `fix/<fix-name>`.
  - Never implement features or fixes directly on `main` or `development`.
  - AI coding agents MUST NEVER merge branches into `development` or `main`, or push production changes, without explicit developer authorization.

## 6. External Integrations & Interfaces
- **Neon PostgreSQL:** Managed production PostgreSQL database (pooled connection string via server env vars).
- **Redis:** Managed Redis (TLS + auth) used by `apps/web` (caching, rate limiting, publishing realtime events) and `apps/realtime` (Socket.IO Pub/Sub fan-out, online presence).
- **Cloudinary:** Server-side signed uploads (via `/api/uploads`), CDN image delivery, and asset deletion on post edit/delete, avatar update, and account deletion.
- **Google OAuth 2.0:** Configured through Better Auth for one-click sign-in alongside Email + Password.
- **Realtime Service (`apps/realtime`):** Dedicated WebSocket/Socket.IO endpoint hosted on a persistent Node container (e.g., Railway / Fly.io / Render / VPS) with strict CORS restricted to the web app origin and authenticated handshakes.

## 7. Non-Functional Requirements

### 7.1 Security (First-Class Requirement)
- **Authentication & Authorization:** Strong password hashing (Better Auth scrypt/Argon2), `HttpOnly` + `Secure` + `SameSite=Lax` cookies, session fixation/hijacking protection, instant DB/Redis session revocation + Socket.IO force-disconnect on account deletion, strict server-side ownership, visibility, ancestor reply-lock, and membership checks on every route/action/socket subscription.
- **Input Validation & Data Protection:** Server-side Zod validation for every API route, Server Action, and Socket.IO payload with explicit length/size caps; parameterized queries via Drizzle ORM (SQL injection protection); React escaping + safe UGC rendering (XSS protection); CSRF protection via Better Auth + origin checks.
- **API & Application Security:** Redis-backed rate limiting on auth, uploads, posting, username changes, friend requests, and messaging; strict request body size limits; security HTTP headers (CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`); tight CORS for `apps/realtime`; brute-force protection; sanitized error responses (never leaking internal stack traces or DB details).
- **File Upload Security:** Single-file uploads via `/api/uploads` (≤4 MB posts, ≤2 MB avatars) with server-side MIME type + magic-byte signature validation before Cloudinary upload, safe Cloudinary storage/delivery, and zero client exposure of Cloudinary secrets.
- **Database & Infrastructure Security:** Validated env vars (Zod-checked startup config), Neon connection pooling, least-privilege DB credentials, authenticated TLS Redis connection, structured logging without secrets/PII leakage.

### 7.2 Performance & Maintainability
- Cursor-based pagination across feed, comments, notifications, search, and message history.
- Avoid N+1 queries (batched Drizzle queries/joins and Redis caching for hot read paths like unread counts, presence, and public profile metadata).
- Meaningful comments restricted to complex business logic, non-obvious decisions, validation rules, and security-sensitive paths.

## 8. Open Questions & Ambiguities
All architectural, functional, security, and edge-case ambiguities have been resolved. Intentional downstream details deferred to their dedicated phases:
- **Exact relational tables, columns, constraints, and `pg_trgm` indexes:** Phase 4 (`/agentic-db`).
- **Brand name, color palette tokens, and responsive component layout specs:** Phase 4b (`/agentic-design`).
