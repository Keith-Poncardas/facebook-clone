---
artifact: database-architecture
status: approved
version: 3
updated_at: '2026-12-03T17:46:52Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
---

# Database Architecture

## 1. Database Paradigm & Overview

- **Paradigm:** **Hybrid** — **Relational primary store (PostgreSQL)** + **ephemeral Key-Value & Pub/Sub secondary store (Redis)**.
- **Engines & Tooling:**
  - **Development:** Local PostgreSQL managed via pgAdmin + local Redis.
  - **Production:** Neon PostgreSQL (serverless pooled connections) + managed TLS-authenticated Redis.
  - **ORM / Schema Package:** Drizzle ORM in `packages/db`, shared across `apps/web` (authoritative writes & reads) and `apps/realtime` (read-only membership verification when needed).
- **Architectural Boundary Between Stores:**
  - **PostgreSQL** is the sole system of record for users, auth sessions, posts, media asset ownership, comments, likes, friendships, follows, conversations, messages, and notifications. All business invariants, authorization lookups, and search (`pg_trgm`) run against PostgreSQL.
  - **Redis** holds zero authoritative long-term state. It serves four well-bounded purposes:
    1. **Pub/Sub event bridge** from `apps/web` to `apps/realtime` (new messages, notifications, room evictions, force-disconnects).
    2. **Rate limiting** (sliding-window/token-bucket counters with short TTLs).
    3. **Ephemeral realtime state** (online presence heartbeats and typing indicators with TTLs).
    4. **Short-lived read caches** (Better Auth secondary session cache, unread notification counts, public profile summaries—always safely rebuildable from PostgreSQL).
- **Primary Key Convention:** Time-ordered **UUIDv7** (`uuid` native PostgreSQL type) across all entity tables for compact 16-byte indexes, safe public URL exposure (no enumerable sequential IDs), and monotonic cursor-pagination tie-breaking.

---

## 2. Entity / Collection Reference

### 2.1 Authentication & User Profile Tables (Better Auth Compatible)

#### `users`
Stores registered accounts and profile metadata. Public queries MUST select an explicit safe projection (excluding `email` and `email_verified`).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | UUIDv7 |
| `name` | `varchar(100)` | NOT NULL | — | Display name |
| `email` | `varchar(255)` | NOT NULL | UK | Strictly private; never exposed on public profile/SEO routes |
| `email_verified` | `boolean` | NOT NULL | DEFAULT `false` | Better Auth core field |
| `username` | `varchar(30)` | NOT NULL | UK | Lowercase URL-safe handle (`^[a-z0-9_]{3,30}$`) for `/u/[username]` |
| `username_changed_at` | `timestamptz` | NULL | — | Enforces 30-day cooldown between username changes |
| `image` | `text` | NULL | — | Resolved avatar URL (Cloudinary delivery URL or initial Google avatar) |
| `avatar_asset_id` | `uuid` | NULL | FK → `media_assets.id` (`ON DELETE SET NULL`) | Tracks uploaded Cloudinary avatar for ownership & cleanup |
| `bio` | `varchar(500)` | NULL | — | Public profile bio |
| `theme_preference` | `theme_preference_enum` | NOT NULL | DEFAULT `'system'` | Enum: `'system'`, `'light'`, `'dark'` |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Account creation / profile join date |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Last profile modification |

#### `sessions`
Better Auth active sessions (mirrored to Redis secondary cache for fast reads and immediately purged on logout/account deletion).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `user_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | Instant session wipe on account deletion |
| `token` | `varchar(255)` | NOT NULL | UK | High-entropy session token |
| `expires_at` | `timestamptz` | NOT NULL | — | Session expiration |
| `ip_address` | `varchar(64)` | NULL | — | Audit / anomaly tracking |
| `user_agent` | `text` | NULL | — | Device/browser metadata |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `accounts`
Better Auth credential hashes (Email + Password) and linked OAuth providers (Google OAuth).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `user_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | — |
| `account_id` | `varchar(255)` | NOT NULL | — | Provider account ID or user ID for credentials |
| `provider_id` | `varchar(50)` | NOT NULL | — | `'credential'` or `'google'` |
| `access_token` | `text` | NULL | — | OAuth access token |
| `refresh_token` | `text` | NULL | — | OAuth refresh token |
| `id_token` | `text` | NULL | — | OAuth ID token |
| `access_token_expires_at` | `timestamptz` | NULL | — | — |
| `refresh_token_expires_at` | `timestamptz` | NULL | — | — |
| `scope` | `text` | NULL | — | Granted OAuth scopes |
| `password` | `text` | NULL | — | Salted hash (Better Auth scrypt/Argon2) for credential accounts |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `verifications`
Better Auth transient verification records (required for Google OAuth PKCE/state validation).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `identifier` | `varchar(255)` | NOT NULL | — | State/lookup key |
| `value` | `text` | NOT NULL | — | Verification payload |
| `expires_at` | `timestamptz` | NOT NULL | — | Short TTL |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

---

### 2.2 Media & Posts Tables

#### `media_assets`
Single authoritative table tracking every image uploaded through `/api/uploads` to Cloudinary (post images, user profile pictures, and story images). Prevents cross-user Cloudinary asset hijacking and simplifies asset cleanup.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | Returned by `/api/uploads` for attachment |
| `owner_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | Must match authenticated user when attaching to a post, avatar, or story |
| `purpose` | `media_purpose_enum` | NOT NULL | — | Enum: `'POST_IMAGE'`, `'AVATAR'`, `'STORY_IMAGE'` |
| `attached_post_id` | `uuid` | NULL | FK → `posts.id` (`ON DELETE CASCADE`) | NULL while pending upload or when `purpose <> 'POST_IMAGE'` |
| `attached_story_id` | `uuid` | NULL | FK → `stories.id` (`ON DELETE CASCADE`) | NULL while pending upload or when `purpose <> 'STORY_IMAGE'` |
| `display_order` | `smallint` | NULL | — | `0..3` when attached to a post; NULL otherwise |
| `cloudinary_public_id` | `varchar(255)` | NOT NULL | UK | Used for Cloudinary CDN deletion |
| `secure_url` | `text` | NOT NULL | — | HTTPS Cloudinary delivery URL |
| `mime_type` | `varchar(50)` | NOT NULL | — | Server-verified via magic bytes (`image/jpeg`, `image/png`, `image/webp`; `image/gif` allowed for `POST_IMAGE` only) |
| `byte_size` | `integer` | NOT NULL | — | `<= 4_194_304` (4 MB) for posts & stories; `<= 2_097_152` (2 MB) for avatars |
| `width` | `integer` | NULL | — | Image width in pixels |
| `height` | `integer` | NULL | — | Image height in pixels |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Enables future orphan cleanup of unattached uploads |

#### `stories`
Ephemeral 24-hour Facebook-like My Day stories (`IMAGE` or `TEXT`, max 3 active per user). Expired rows (`expires_at <= now()`) are strictly excluded from active feeds, viewers, and avatar rings while retained in PostgreSQL so linked chat reply snapshots deterministically display `"Story expired"`.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | UUIDv7; used in `/stories/[id]` |
| `author_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | Hard-deleted on account deletion |
| `type` | `story_type_enum` | NOT NULL | — | Enum: `'IMAGE'`, `'TEXT'` |
| `visibility` | `story_visibility_enum` | NOT NULL | DEFAULT `'PUBLIC'` | Enum: `'PUBLIC'` (all authenticated users), `'PRIVATE'` (author-only) |
| `media_asset_id` | `uuid` | NULL | UK, FK → `media_assets.id` (`ON DELETE CASCADE`) | Required for `IMAGE`; MUST be NULL for `TEXT` |
| `text_content` | `varchar(280)` | NULL | — | Required (`1..280` chars) for `TEXT`; MUST be NULL for `IMAGE` (no captions/overlays) |
| `background_style` | `story_background_enum` | NULL | — | Enum: `'OCEAN_BLUE'`, `'SUNSET_CORAL'`, `'MIDNIGHT_SLATE'`; required for `TEXT`, NULL for `IMAGE` |
| `expires_at` | `timestamptz` | NOT NULL | — | Strictly `created_at + interval '24 hours'` |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Slideshow chronological order key |

#### `story_reactions`
Per-story binary Heart reaction toggle table (composite PK prevents duplicate reactions per user).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `story_id` | `uuid` | NOT NULL | PK, FK → `stories.id` (`ON DELETE CASCADE`) | — |
| `user_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | Non-author enforced at service layer |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `story_views`
Tracks per-viewer story views for author viewer counts/lists and seen vs unseen avatar story ring states.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `story_id` | `uuid` | NOT NULL | PK, FK → `stories.id` (`ON DELETE CASCADE`) | — |
| `viewer_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | — |
| `viewed_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Idempotent upsert (`ON CONFLICT DO NOTHING`) |

#### `posts`
Stores original posts and in-app reposts / quote-shares.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | Used in `/posts/[id]` |
| `author_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | Hard-deleted on account deletion |
| `content` | `text` | NULL | — | Max 5,000 chars; optional if images attached or `is_share = true` |
| `visibility` | `post_visibility_enum` | NOT NULL | DEFAULT `'PUBLIC'` | Enum: `'PUBLIC'`, `'FRIENDS'`, `'ONLY_ME'` |
| `is_share` | `boolean` | NOT NULL | DEFAULT `false` | Distinguishes a repost whose original was deleted (`shared_post_id IS NULL`) from a normal post |
| `shared_post_id` | `uuid` | NULL | FK → `posts.id` (`ON DELETE SET NULL`) | References original `PUBLIC` post; NULL renders `"Post unavailable"` when `is_share = true` |
| `edited_at` | `timestamptz` | NULL | — | Set when author edits content/visibility/images |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Primary feed sort key |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Used in `sitemap.xml` `lastmod` |

#### `post_likes`
Binary Like / Unlike junction table for posts.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `post_id` | `uuid` | NOT NULL | PK, FK → `posts.id` (`ON DELETE CASCADE`) | — |
| `user_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | — |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

---

### 2.3 Comments & Nested Replies Tables

#### `comments`
Supports up to 3 nesting levels (`depth` 1..3), O(1) subtree `replies_disabled` enforcement via `root_comment_id` + `parent_comment_id`, and `[Comment deleted]` soft-delete placeholders for parent comments with active replies.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `post_id` | `uuid` | NOT NULL | FK → `posts.id` (`ON DELETE CASCADE`) | — |
| `author_id` | `uuid` | NULL | FK → `users.id` (`ON DELETE SET NULL`) | NULL only when soft-deleted (`deleted_at IS NOT NULL`) |
| `parent_comment_id` | `uuid` | NULL | FK → `comments.id` (`ON DELETE CASCADE`) | Immediate parent (`NULL` for Level 1) |
| `root_comment_id` | `uuid` | NULL | FK → `comments.id` (`ON DELETE CASCADE`) | Top-level thread ancestor (`NULL` for Level 1; Level-1 ID for Levels 2 & 3) |
| `depth` | `smallint` | NOT NULL | DEFAULT `1` | Strictly `1`, `2`, or `3` |
| `content` | `text` | NULL | — | Max 2,000 chars; `NULL` when soft-deleted (`[Comment deleted]`) |
| `replies_disabled` | `boolean` | NOT NULL | DEFAULT `false` | Locks replies across this comment and its descendant subtree for other users |
| `edited_at` | `timestamptz` | NULL | — | — |
| `deleted_at` | `timestamptz` | NULL | — | Non-null only for soft-deleted parents retaining active child replies |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `comment_likes`
Binary Like / Unlike junction table for comments.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `comment_id` | `uuid` | NOT NULL | PK, FK → `comments.id` (`ON DELETE CASCADE`) | — |
| `user_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | — |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

---

### 2.4 Social Graph Tables (Strictly Independent)

#### `friendships`
Stores both pending friend requests and accepted mutual friendships using canonical user-pair ordering (`user_low_id < user_high_id`) to eliminate reciprocal duplicate race conditions. Rejected, canceled, or unfriended rows are deleted.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `user_low_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | `LEAST(user_a, user_b)` |
| `user_high_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | `GREATEST(user_a, user_b)` |
| `requester_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | User who sent the request |
| `status` | `friendship_status_enum` | NOT NULL | DEFAULT `'PENDING'` | Enum: `'PENDING'`, `'ACCEPTED'` |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Request sent timestamp |
| `accepted_at` | `timestamptz` | NULL | — | Populated when `status = 'ACCEPTED'` |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `follows`
One-way asymmetric follow relationship, completely separate from `friendships`.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `follower_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | User performing the follow |
| `following_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | User being followed |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

---

### 2.5 Real-Time Messaging Tables (Text-Only)

#### `conversations`
Represents both 1-on-1 direct threads and group chats (max 50 members).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | Socket.IO room key `conv:<id>` |
| `type` | `conversation_type_enum` | NOT NULL | — | Enum: `'DIRECT'`, `'GROUP'` |
| `direct_pair_key` | `varchar(73)` | NULL | UK | `DIRECT` only: `"<low_uuid>:<high_uuid>"` ensuring a single DM thread per pair |
| `name` | `varchar(100)` | NULL | — | `GROUP` only: group chat display title |
| `created_by_id` | `uuid` | NULL | FK → `users.id` (`ON DELETE SET NULL`) | Original creator |
| `last_message_at` | `timestamptz` | NULL | — | Updated on every new message for fast inbox sorting |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |
| `updated_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

#### `conversation_participants`
Tracks conversation membership, group admin roles, and per-conversation unread watermarks.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `conversation_id` | `uuid` | NOT NULL | PK, FK → `conversations.id` (`ON DELETE CASCADE`) | — |
| `user_id` | `uuid` | NOT NULL | PK, FK → `users.id` (`ON DELETE CASCADE`) | Removed on leave, admin kick, or account deletion |
| `role` | `participant_role_enum` | NOT NULL | DEFAULT `'MEMBER'` | Enum: `'MEMBER'`, `'ADMIN'` |
| `last_read_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Messages after this timestamp (from other senders) count as unread |
| `joined_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Tie-breaker for automatic admin handoff (oldest remaining member) |

#### `messages`
Text-only user message log with optional native story-reply reference (`story_id` + `has_story_snapshot`; no general user file/media attachment columns).

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `conversation_id` | `uuid` | NOT NULL | FK → `conversations.id` (`ON DELETE CASCADE`) | — |
| `sender_id` | `uuid` | NULL | FK → `users.id` (`ON DELETE SET NULL`) | `NULL` after sender account deletion → UI renders `"Deleted User"` |
| `body` | `text` | NOT NULL | — | 1..2,000 characters; text-only |
| `has_story_snapshot` | `boolean` | NOT NULL | DEFAULT `false` | Distinguishes a story reply whose original story was deleted (`story_id IS NULL` → `"Story unavailable"`) from a normal message |
| `story_id` | `uuid` | NULL | FK → `stories.id` (`ON DELETE SET NULL`) | References original story for clickable snapshot preview; expired stories render `"Story expired"` |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | Cursor-pagination sort key |

---

### 2.6 Notifications Table

#### `notifications`
Persisted in-app notification feed with toggle-spam deduplication.

| Column | Type | Nullability | Key / Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | NOT NULL | PK | — |
| `recipient_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | — |
| `actor_id` | `uuid` | NOT NULL | FK → `users.id` (`ON DELETE CASCADE`) | Cleans up actor's notifications on account deletion |
| `type` | `notification_type_enum` | NOT NULL | — | `'POST_LIKE'`, `'POST_COMMENT'`, `'COMMENT_REPLY'`, `'COMMENT_LIKE'`, `'POST_SHARE'`, `'FRIEND_REQUEST'`, `'FRIEND_ACCEPT'`, `'NEW_FOLLOWER'`, `'STORY_HEART'`, `'STORY_REPLY'` |
| `post_id` | `uuid` | NULL | FK → `posts.id` (`ON DELETE CASCADE`) | Related post (when applicable) |
| `comment_id` | `uuid` | NULL | FK → `comments.id` (`ON DELETE CASCADE`) | Related comment (when applicable) |
| `story_id` | `uuid` | NULL | FK → `stories.id` (`ON DELETE CASCADE`) | Related story (for `STORY_HEART` and `STORY_REPLY`) |
| `conversation_id` | `uuid` | NULL | FK → `conversations.id` (`ON DELETE CASCADE`) | Related DM thread (for `STORY_REPLY` redirect to `/messages?c=[id]`) |
| `dedup_key` | `varchar(160)` | NULL | — | Populated for toggleable types (`POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, `FRIEND_REQUEST`, `STORY_HEART`) and retry-safe `STORY_REPLY` (`STORY_REPLY:<messageId>`) |
| `is_read` | `boolean` | NOT NULL | DEFAULT `false` | — |
| `read_at` | `timestamptz` | NULL | — | — |
| `created_at` | `timestamptz` | NOT NULL | DEFAULT `now()` | — |

---

### 2.7 Redis Ephemeral Keyspace & Pub/Sub Contracts

| Pattern / Channel | Structure | TTL | Purpose & Invalidation |
|---|---|---|---|
| `rt:events:message` | Pub/Sub | — | Published by `apps/web` after `messages` insert; `apps/realtime` emits to `conv:<id>` & participant unread badges |
| `rt:events:notification` | Pub/Sub | — | Published by `apps/web` after `notifications` insert; `apps/realtime` emits to `user:<recipientId>` |
| `rt:control:evict` | Pub/Sub | — | Published on group member removal/leave; `apps/realtime` removes user sockets from `conv:<id>` immediately |
| `rt:control:disconnect` | Pub/Sub | — | Published on account deletion; `apps/realtime` force-disconnects all sockets for `userId` |
| `presence:user:<userId>` | Set / Heartbeat | `60s` | Active socket presence for online indicators |
| `rl:<scope>:<key>` | Counter / Window | `60s–3600s` | Rate limiting (auth, uploads, posts, friend requests, messaging, username changes) |
| `cache:unread:notif:<userId>` | String (int) | `300s` | Cached unread notification badge; invalidated on insert/mark-read |
| `cache:profile:<username>` | JSON | `60s` | Cached public profile header + counts; invalidated on profile/avatar edit or account delete |
| `ba:session:<token>` | JSON | Session TTL | Better Auth secondary session cache; deleted immediately on logout or account deletion |

---

## 3. Relationships & Access Patterns

### 3.1 Key Relational Access Patterns
1. **Newsfeed Query (Cursor-Paginated):**
   - Resolve viewer's accepted friend IDs (`friendships WHERE status = 'ACCEPTED'`) and followed user IDs (`follows WHERE follower_id = :viewer`).
   - Query `posts` where:
     - `author_id = :viewer`, OR
     - `author_id IN (:friendIds) AND visibility IN ('PUBLIC', 'FRIENDS')`, OR
     - `author_id IN (:followedIds) AND visibility = 'PUBLIC'`.
   - Order by `(created_at DESC, id DESC)` with keyset cursor `(cursor_created_at, cursor_id)` and `LIMIT 20`.
   - Batch-load attached `media_assets`, `shared_post` (enforcing `shared_post.visibility = 'PUBLIC'` or stripping to `"Post unavailable"`), aggregate like/comment/share counts, and viewer's `post_likes` state—zero N+1 queries.
2. **Public Profile & SEO Pages (`/u/[username]`, `/posts/[id]`, `sitemap.xml`):**
   - Look up `users` by `username` using an explicit public column whitelist (never fetching `email`).
   - Fetch posts filtered by viewer relationship (`PUBLIC` only for unauthenticated/non-friends; `PUBLIC` + `FRIENDS` for friends; all for owner).
   - `sitemap.xml` streams `users.username` and `posts.id WHERE visibility = 'PUBLIC'` ordered by `updated_at DESC`.
3. **Nested Comment Thread Retrieval & Subtree Reply-Lock Check:**
   - Fetch top-level comments (`post_id = :postId AND depth = 1`) cursor-paginated, then batch-fetch replies (`root_comment_id IN (:topLevelIds)`) in one query and assemble the 3-level tree in memory.
   - Before inserting a reply to `targetComment`:
     - If `targetComment.deleted_at IS NOT NULL` → reject (`400 Bad Request`).
     - Compute `effectiveParentId = targetComment.depth === 3 ? targetComment.parent_comment_id : targetComment.id` and `effectiveDepth = Math.min(targetComment.depth + 1, 3)`.
     - Fetch `comments WHERE id IN (targetComment.id, targetComment.parent_comment_id, targetComment.root_comment_id)` (1–3 rows via PK). If ANY row has `replies_disabled = true AND row.author_id !== currentUserId` → reject (`403 Forbidden`).
4. **Search & Discovery:**
   - User search: `users` matched on `username` / `name` via `pg_trgm` `ILIKE` / similarity, ordered by match quality.
   - Public post search: `posts WHERE visibility = 'PUBLIC' AND content ILIKE :q` backed by partial GIN trigram index.
   - Discover People: active users excluding self and existing accepted friends/pending requests.
5. **Messaging Inbox & Conversation History:**
   - Inbox: join `conversation_participants` (`user_id = :viewer`) with `conversations` ordered by `COALESCE(last_message_at, created_at) DESC`, computing unread count via `messages WHERE conversation_id = c.id AND created_at > cp.last_read_at AND (sender_id IS NULL OR sender_id <> :viewer)`.
   - History: `messages WHERE conversation_id = :convId` ordered by `(created_at DESC, id DESC)` with keyset cursor.

---

## 4. Business Rules & Data Integrity Constraints

### 4.1 Explicit Database Constraints
- **Accounts uniqueness:** `UNIQUE (provider_id, account_id)` on `accounts`.
- **Username rules:** `UNIQUE (username)` on `users`; `CHECK (username ~ '^[a-z0-9_]{3,30}$')`.
- **Media asset limits & integrity:**
  - `UNIQUE (cloudinary_public_id)`.
  - `CHECK (byte_size > 0 AND ((purpose IN ('POST_IMAGE', 'STORY_IMAGE') AND byte_size <= 4194304) OR (purpose = 'AVATAR' AND byte_size <= 2097152)))`.
  - `CHECK (NOT (attached_post_id IS NOT NULL AND attached_story_id IS NOT NULL))` (an asset attaches to at most one entity).
  - `CHECK ((attached_post_id IS NULL AND display_order IS NULL) OR (attached_post_id IS NOT NULL AND purpose = 'POST_IMAGE' AND display_order BETWEEN 0 AND 3))`.
  - `CHECK (attached_story_id IS NULL OR purpose = 'STORY_IMAGE')`.
  - Partial unique index: `UNIQUE (attached_post_id, display_order) WHERE attached_post_id IS NOT NULL` (enforces max 4 ordered images per post at the DB layer) and `UNIQUE (attached_story_id) WHERE attached_story_id IS NOT NULL`.
- **Stories invariants:**
  - `CHECK ((type = 'IMAGE' AND media_asset_id IS NOT NULL AND text_content IS NULL AND background_style IS NULL) OR (type = 'TEXT' AND media_asset_id IS NULL AND text_content IS NOT NULL AND char_length(btrim(text_content)) BETWEEN 1 AND 280 AND background_style IS NOT NULL))`.
  - `CHECK (expires_at > created_at)`.
  - `UNIQUE (media_asset_id) WHERE media_asset_id IS NOT NULL`.
  - Max **3 active non-expired stories** per user (`expires_at > now()`): enforced transactionally by locking the author's `users` row (`SELECT id FROM users WHERE id = :authorId FOR UPDATE`) before counting active stories and inserting.
  - `messages`: `CHECK (story_id IS NULL OR has_story_snapshot = true)`.
- **Post content & sharing invariants:**
  - `CHECK (content IS NULL OR char_length(content) <= 5000)`.
  - `CHECK (shared_post_id IS NULL OR is_share = true)`.
  - `CHECK (shared_post_id IS NULL OR shared_post_id <> id)` (cannot share self).
- **Comment depth & soft-delete invariants:**
  - `CHECK (depth BETWEEN 1 AND 3)`.
  - `CHECK ((depth = 1 AND parent_comment_id IS NULL AND root_comment_id IS NULL) OR (depth > 1 AND parent_comment_id IS NOT NULL AND root_comment_id IS NOT NULL))`.
  - `CHECK (content IS NULL OR char_length(content) <= 2000)`.
  - `CHECK ((deleted_at IS NULL AND content IS NOT NULL AND author_id IS NOT NULL) OR (deleted_at IS NOT NULL AND content IS NULL))`.
- **Social graph invariants:**
  - `friendships`: `CHECK (user_low_id < user_high_id)`, `CHECK (requester_id IN (user_low_id, user_high_id))`, `UNIQUE (user_low_id, user_high_id)`.
  - `follows`: `CHECK (follower_id <> following_id)`, PK `(follower_id, following_id)`.
- **Messaging invariants:**
  - `conversations`: `CHECK ((type = 'DIRECT' AND direct_pair_key IS NOT NULL AND name IS NULL) OR (type = 'GROUP' AND direct_pair_key IS NULL AND name IS NOT NULL))`, `UNIQUE (direct_pair_key)`.
  - `messages`: `CHECK (char_length(body) BETWEEN 1 AND 2000)`.
  - Group size cap (`<= 50` participants): enforced transactionally by locking the `conversations` row (`FOR UPDATE`) before inserting into `conversation_participants`.
- **Notifications invariants:**
  - `CHECK (recipient_id <> actor_id)` (no self-notifications).
  - Partial unique index: `UNIQUE (recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL` (prevents toggle-spam duplicates).

### 4.2 Transactional Workflows & Hybrid Account Deletion Order
Account deletion runs inside a single PostgreSQL transaction (after re-authentication verification), followed by post-commit Redis & Cloudinary side effects:
1. **Collect Cloudinary IDs:** Select all `cloudinary_public_id` rows from `media_assets WHERE owner_id = :userId`.
2. **Handle Group Chat Admin Handoff & Empty Groups:**
   - For every `GROUP` conversation where the user is a participant: lock the conversation row, delete the user's `conversation_participants` row, and if remaining count = 0 delete the `conversations` row; else if no `ADMIN` remains, promote the remaining participant with the oldest `joined_at` to `'ADMIN'`.
   - Record affected group conversation IDs for Redis `rt:control:evict` notifications.
3. **Hybrid Comment Cleanup (Leaf Delete + Parent Anonymize):**
   - Delete authored comments with zero child comments bottom-up (`depth = 3`, then `depth = 2`, then `depth = 1`).
   - Update any remaining authored comments (which have active child replies from other users): `SET author_id = NULL, content = NULL, deleted_at = now()`.
4. **Delete User Row (`DELETE FROM users WHERE id = :userId`):**
   - Cascades automatically delete: `sessions`, `accounts`, `posts` (and all comments/likes on those posts), `stories` (and all `story_reactions` / `story_views`), `media_assets` (including `STORY_IMAGE`), `post_likes`, `comment_likes`, `friendships`, `follows`, `notifications` (received & triggered), and remaining `conversation_participants` rows.
   - `ON DELETE SET NULL` automatically anonymizes `messages.sender_id = NULL` (`"Deleted User"`), detaches `messages.story_id = NULL` (`"Story unavailable"` when `has_story_snapshot = true`), and detaches `posts.shared_post_id = NULL` (`"Post unavailable"`).
   - Clean up any `DIRECT` conversations that now have 0 remaining participants.
5. **Commit Transaction → Post-Commit Side Effects:**
   - Purge Better Auth session keys & profile cache from Redis; publish `rt:control:disconnect` to immediately drop active Socket.IO connections.
   - Best-effort delete all collected `cloudinary_public_id` assets from Cloudinary, logging any transient CDN failures without failing the user request.

---

## 5. Indexing & Scalability Strategy

### 5.1 Required Indexes
- **Users & Auth:**
  - `users`: PK `(id)`, UNIQUE `(email)`, UNIQUE `(username)`, GIN `pg_trgm` on `(username gin_trgm_ops)` and `(name gin_trgm_ops)`, B-tree `(updated_at DESC)` for sitemap generation.
  - `sessions`: UNIQUE `(token)`, B-tree `(user_id)`, B-tree `(expires_at)` for expired session cleanup.
  - `accounts`: UNIQUE `(provider_id, account_id)`, B-tree `(user_id)`.
- **Media Assets & Stories:**
  - `media_assets`: UNIQUE `(cloudinary_public_id)`, partial UNIQUE `(attached_post_id, display_order) WHERE attached_post_id IS NOT NULL`, partial UNIQUE `(attached_story_id) WHERE attached_story_id IS NOT NULL`, B-tree `(owner_id, created_at DESC)`.
  - `stories`: B-tree `(author_id, expires_at DESC, created_at ASC)` (author active cap check & grouped slideshow lookup), B-tree `(expires_at DESC, visibility, author_id)` (batched avatar story-ring & Newsfeed tray hydration), partial UNIQUE `(media_asset_id) WHERE media_asset_id IS NOT NULL`.
  - `story_reactions`: PK `(story_id, user_id)`, B-tree `(user_id, created_at DESC)`.
  - `story_views`: PK `(story_id, viewer_id)`, B-tree `(viewer_id, story_id)` (batched seen/unseen ring status lookup).
- **Posts & Likes:**
  - `posts`: B-tree `(author_id, created_at DESC, id DESC)` (owner & friend feed/profile), B-tree `(author_id, visibility, created_at DESC, id DESC)` (follower/public profile), partial B-tree `(updated_at DESC) WHERE visibility = 'PUBLIC'` (sitemap), partial GIN `pg_trgm` `(content gin_trgm_ops) WHERE visibility = 'PUBLIC'` (public post search), B-tree `(shared_post_id) WHERE shared_post_id IS NOT NULL` (share counts).
  - `post_likes`: PK `(post_id, user_id)`, B-tree `(user_id, created_at DESC)`.
- **Comments & Likes:**
  - `comments`: B-tree `(post_id, depth, created_at ASC, id ASC)` (top-level pagination), B-tree `(root_comment_id, created_at ASC, id ASC) WHERE root_comment_id IS NOT NULL` (batch thread hydration), B-tree `(parent_comment_id) WHERE parent_comment_id IS NOT NULL` (reply existence check on delete), B-tree `(author_id) WHERE author_id IS NOT NULL` (account deletion cleanup).
  - `comment_likes`: PK `(comment_id, user_id)`.
- **Social Graph:**
  - `friendships`: UNIQUE `(user_low_id, user_high_id)`, B-tree `(user_low_id, status)`, B-tree `(user_high_id, status)`, B-tree `(requester_id, status)`.
  - `follows`: PK `(follower_id, following_id)`, B-tree `(following_id, created_at DESC)` (followers list & count).
- **Messaging:**
  - `conversations`: UNIQUE `(direct_pair_key) WHERE direct_pair_key IS NOT NULL`, B-tree `(last_message_at DESC NULLS LAST)`.
  - `conversation_participants`: PK `(conversation_id, user_id)`, B-tree `(user_id, conversation_id)` (inbox lookup), B-tree `(conversation_id, joined_at ASC)` (admin auto-transfer).
  - `messages`: B-tree `(conversation_id, created_at DESC, id DESC)` (cursor-paginated history & unread counts), B-tree `(sender_id) WHERE sender_id IS NOT NULL`, partial B-tree `(story_id) WHERE story_id IS NOT NULL`.
- **Notifications:**
  - `notifications`: B-tree `(recipient_id, created_at DESC, id DESC)` (notification feed), partial B-tree `(recipient_id) WHERE is_read = false` (fast unread badge count), partial UNIQUE `(recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`.

### 5.2 Scalability & Neon Serverless Considerations
- **Keyset (Cursor) Pagination Everywhere:** Zero `OFFSET` queries on feeds, comments, messages, notifications, or search results—keeps latency flat as tables grow.
- **Neon Connection Pooling:** `apps/web` connects through Neon's pooled connection string (`@neondatabase/serverless` HTTP/pool driver) while Drizzle migrations run against the direct (unpooled) URL.
- **Extensions Required:** Enable `pg_trgm` once in initial database setup (supported natively on local PostgreSQL and Neon PostgreSQL).
- **Avoid Premature Denormalization:** Counts (likes, comments, followers) are computed via indexed aggregates or cached in Redis with short TTLs for hot profiles; counter-cache columns can be added later only if profiling demonstrates a bottleneck.

---

## 6. Design Decisions & Rationale

1. **Unified `media_assets` Table (Instead of Separate `post_images` + `pending_uploads`):** Tracks pre-upload ownership, enforces the 4-image post cap via a partial unique constraint on `(attached_post_id, display_order)`, prevents cross-user Cloudinary asset hijacking, and gives account deletion a single table to collect all `cloudinary_public_id`s.
2. **Denormalized `root_comment_id` + `depth` on `comments`:** Eliminates recursive CTEs for both nested thread loading and subtree `replies_disabled` authorization checks—every reply-lock check inspects at most 3 primary-key rows (`target`, `parent`, `root`).
3. **`is_share` Boolean Alongside Nullable `shared_post_id`:** Cleanly distinguishes a repost whose original post was deleted (`is_share = true AND shared_post_id IS NULL` → `"Post unavailable"`) from a regular text post without storing tombstone post records.
4. **Canonical Pair Ordering on `friendships` + `direct_pair_key` on `conversations`:** Enforces uniqueness for symmetric 2-user relationships directly in PostgreSQL, eliminating duplicate DM threads and simultaneous friend-request race conditions.
5. **Partial Unique Index on `notifications.dedup_key`:** Stops repeated Like/Unlike or Follow/Unfollow toggling from spamming notifications at the database level while allowing unlimited distinct comments/replies/shares.
6. **Per-Participant `last_read_at` Watermark (Instead of Per-Message Read Receipts Table):** Matches v1 scope (unread message badges without per-message `"Seen"` receipts), keeping message writes O(1) and avoiding an `O(messages × participants)` explosion in 50-person group chats.
