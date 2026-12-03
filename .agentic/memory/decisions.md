# Architectural Decision Records (ADRs)

> Git-tracked project memory for durable architectural decisions.
> Add entries via `atool memory add decisions --title "..." --body "..."`.


## ADR-001: Vercel Serverless Web App + Separate Socket.IO Realtime Service (2026-12-01)
- **Decision:** Host the Next.js web application (`apps/web`) on Vercel (serverless) and deploy a separate lightweight Node.js + Socket.IO service (`apps/realtime`) backed by Redis Pub/Sub for real-time messaging, presence, typing indicators, and notifications.
- **Rationale:** Vercel serverless functions do not support persistent WebSocket connections; isolating Socket.IO into a minimal Node service bridged via Redis Pub/Sub avoids third-party realtime vendor lock-in while keeping Next.js deployments standard.

## ADR-002: pnpm Monorepo with Drizzle ORM & Better Auth (2026-12-01)
- **Decision:** Organize the repo as a pnpm workspace (`apps/web`, `apps/realtime`, `packages/db`, `packages/shared`) using Drizzle ORM (local PostgreSQL/pgAdmin in dev, Neon PostgreSQL in prod) and Better Auth (Email + Password + Google OAuth, database/Redis sessions, no email vendor in v1).
- **Rationale:** Shared Drizzle schema and Zod contracts eliminate drift between the web app and realtime service, Drizzle keeps serverless cold starts fast with full SQL control, and Better Auth provides immediate session revocation and CSRF/fixation protection out of the box.

## ADR-003: Per-Post Visibility & Hybrid Account Deletion Policy (2026-12-01)
- **Decision:** Enforce per-post visibility (`PUBLIC` default, `FRIENDS`, `ONLY_ME`) with public SEO indexing strictly restricted to public profiles and `PUBLIC` posts. On account deletion (immediate after re-authentication), hard-delete personal data, sessions, posts, Cloudinary images, likes, social links, and leaf comments, while anonymizing sent chat messages (`"Deleted User"`) and parent comments with active replies (`"[Comment deleted]"`).
- **Rationale:** Protects private user data from search engines and unauthorized access while preventing account deletions from breaking other users' chat histories or nested comment threads.

## ADR-004: Strictly Independent Friends vs Following & 3-Level Nested Comments (2026-12-01)
- **Decision:** Store Friends (mutual) and Following (one-way) in independent tables without auto-follow side effects. Cap nested comments at 3 levels (`top-level → reply → reply-to-reply`) with frontend + backend `repliesDisabled` enforcement per comment.
- **Rationale:** Satisfies the requirement to keep social graph semantics distinct and keeps nested comment rendering/querying predictable and performant.

## ADR-005: Unified Write Path in apps/web + Thin Realtime Fan-Out

- **Date:** 2026-12-01

All persistent mutations (posts, comments, social actions, notifications, chat messages, and group chat management) flow through Next.js APIs in apps/web for a single Better Auth, Zod, and Redis rate-limit boundary, publishing fan-out events over Redis Pub/Sub to apps/realtime. apps/realtime handles WebSocket delivery, online presence, and typing indicators.

## ADR-006: Vercel-Compatible Single-File Image Uploads (4 MB Post / 2 MB Avatar)

- **Date:** 2026-12-01

Cap post images at 4 MB (up to 4 per post) and avatars at 2 MB, uploading one file per request to Next.js /api/uploads so every request stays under Vercel's 4.5 MB serverless body limit while preserving 100% server-side MIME + magic-byte validation before Cloudinary upload.

## ADR-007: Short-Lived Socket.IO Auth Tokens, Media Asset Ownership & Notification Deduplication

- **Date:** 2026-12-01

Standardize Socket.IO authentication on 60s signed tokens minted by apps/web /api/realtime/token with Redis control events for immediate group room eviction and account-deletion disconnects. Track pre-uploaded Cloudinary files in media_assets (ownerId + nullable attachedPostId) to prevent cross-user hijacking with best-effort CDN cleanup. Enforce canonical user-pair uniqueness with atomic auto-accept on reciprocal friend requests and deduplicate toggleable notifications by (recipient, actor, type, target).

## ADR-008: Relational PostgreSQL Schema Design (UUIDv7, Unified media_assets, Denormalized Comment Roots, Canonical Pair Keys)

- **Date:** 2026-12-01

Approved 15-table PostgreSQL schema (UUIDv7 PKs) paired with Redis for ephemeral Pub/Sub, presence, rate limiting, and short-TTL caches. Key choices: unified media_assets table enforcing 4-image post cap via partial unique (attached_post_id, display_order); denormalized root_comment_id + depth (1..3) on comments for O(1) subtree replies_disabled checks without recursive CTEs; posts.is_share + nullable shared_post_id for graceful Post unavailable fallbacks; canonical user_low_id < user_high_id on friendships and direct_pair_key on conversations; partial unique dedup_key on notifications; last_read_at watermark on conversation_participants.

## ADR-009: Stories (My Day) Data Model, Visibility, Chat Snapshots & Story Rings

- **Date:** 2026-12-03

Extend SocialBook with 24-hour ephemeral Stories (IMAGE via STORY_IMAGE <=4MB JPEG/PNG/WebP with zero captions/overlays; TEXT <=280 chars with 3 gradient presets OCEAN_BLUE/SUNSET_CORAL/MIDNIGHT_SLATE), max 3 active stories per user enforced transactionally with FOR UPDATE on users, two strict backend-enforced visibilities (PUBLIC for all authenticated users; PRIVATE author-only excluding even friends), story_views tracking for viewer lists and seen/unseen Avatar ring states, per-story Heart reactions (STORY_HEART), and story replies reusing existing 1-on-1 DIRECT conversations via messages.story_id + has_story_snapshot (preserving expired rows in PostgreSQL for deterministic Story expired vs Story unavailable fallbacks) plus STORY_REPLY notifications over existing Redis Pub/Sub channels.
