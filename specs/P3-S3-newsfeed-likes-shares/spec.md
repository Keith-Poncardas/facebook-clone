---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T06:50:18Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P3-S3 — Cursor-Paginated Newsfeed, Post Likes & In-App Repost/Quote-Share

## 1. Traceability
- **Roadmap Phase:** `PHASE-3` (*Social Graph, Posts, Newsfeed & Discovery*)
- **Specification ID:** `P3-S3` (`newsfeed-likes-shares`)
- **Depends On:** `P3-S2` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.2 (Newsfeed Composition, Per-Post Visibility `PUBLIC`/`FRIENDS`/`ONLY_ME`, Binary Post Likes, In-App Repost / Quote-Share of `PUBLIC` posts only, Copy Shareable Link, `"Post unavailable"` fallback when original post is deleted or changed to non-public)
  - `docs/context/project-context.md` Section 4.5 (Strictly independent Friends vs Following semantics — following does NOT grant access to `FRIENDS` posts)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (CSRF, session guards, Redis rate limiting, cursor-based pagination, zero N+1 batched queries, XSS-safe UGC rendering)
  - `docs/database/architecture.md` Section 2.2 (`posts`, `media_assets`, `post_likes`), Section 3.1 (Newsfeed Query, batched hydration, `shared_post.visibility = 'PUBLIC'` enforcement), Section 4.1 (Post sharing constraints `posts_share_flag_check` & `posts_no_self_share_check`), Section 5.1 (post, like, and `shared_post_id` indexes), Section 6 (Design Decision #3: `is_share` + nullable `shared_post_id`)
  - `.agentic/memory/decisions.md` `ADR-003`, `ADR-004`, `ADR-005`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P3-S3`)

## 2. Objective & Scope

### Objective
Deliver the authenticated reverse-chronological, cursor-paginated Newsfeed (`GET /api/feed` and `/feed` SSR + interactive infinite/load-more UI), idempotent binary post Like/Unlike APIs and optimistic UI, and in-app Repost / Quote-Share of `PUBLIC` posts with embedded original-post cards, Copy Link controls, and graceful `"Post unavailable"` fallback rendering whenever an original post is deleted or restricted from `PUBLIC`.

### In Scope
- **Shared Validation & Rate-Limit Contracts (`packages/shared`):**
  - Add `feedQuerySchema` in `packages/shared/src/schemas/post.ts` (optional `cursor` string `1..256`, coerced integer `limit` `1..50`, default `LIMITS.DEFAULT_PAGE_SIZE = 20`).
  - Add `sharePostBodySchema` in `packages/shared/src/schemas/post.ts` for `POST /api/posts/[id]/share` (`content`: optional trimmed string `<= 5,000` chars or `null`; `visibility`: `PUBLIC` | `FRIENDS` | `ONLY_ME`, default `'PUBLIC'`; strict unknown-key rejection) alongside existing `sharePostSchema`.
  - Add `RATE_LIMIT_POLICIES.postLikesToggle` (`120` requests / `10 min`, `failureMode: 'open'`, scope `'posts:likes'`) in `packages/shared/src/server/rate-limiter.ts` while reusing `RATE_LIMIT_POLICIES.postsCreate` (`20` / `10 min`, `failureMode: 'open'`) for in-app repost/quote-share creation.
- **Extended Post DTO & Batched Hydration (`apps/web/src/lib/post-types.ts`, `apps/web/src/lib/posts.ts`):**
  - Extend `PostDto` with:
    - `viewerHasLiked: boolean` — `true` if the authenticated viewer has liked the post, `false` otherwise (always `false` for unauthenticated visitors).
    - `sharedPost: SharedPostState | null`:
      - `null` when `post.isShare === false`.
      - `{ status: 'AVAILABLE'; post: SharedPostPreviewDto }` when `post.isShare === true`, `post.sharedPostId !== null`, and the referenced original post exists AND currently has `visibility === 'PUBLIC'`.
      - `{ status: 'UNAVAILABLE' }` when `post.isShare === true` and either `post.sharedPostId === null` (original post was deleted) OR the referenced post's current `visibility !== 'PUBLIC'` (`FRIENDS` or `ONLY_ME`).
  - Extend `hydratePosts(db, rawPosts, viewerId)` to resolve `viewerHasLiked` and `sharedPost` (including original post authors via `PUBLIC_USER_COLUMNS` and original post ordered `media_assets` omitting `cloudinaryPublicId`) in **constant batched query count (zero N+1 queries)** across every post surface (`/feed`, `/u/[username]`, `/posts/[id]`, create/edit/share responses).
  - Update `updatePost` in `apps/web/src/lib/posts.ts` so editing a share post (`existing.isShare === true`) permits updating commentary `content` (including clearing to `null`) and `visibility`, and rejects non-empty `mediaAssetIds` with `400 Bad Request` (since reposts/quote-shares do not carry separate attached photos).
- **Newsfeed Domain Service & API (`apps/web/src/lib/posts.ts`, `apps/web/src/app/api/feed/route.ts`):**
  - `listNewsfeedPosts(deps, viewerId, options)`:
    - Resolves `friendIds = getAcceptedFriendIds(db, viewerId)` and `followingIds = getFollowingIds(db, viewerId)` in parallel.
    - Computes `followedNonFriendIds` (excluding `viewerId` and `friendIds`) so authors who are both friends and followed are matched cleanly once.
    - Queries `posts` matching ANY of:
      1. `posts.authorId = viewerId` (all visibilities: `PUBLIC`, `FRIENDS`, `ONLY_ME`), OR
      2. `posts.authorId IN (friendIds) AND posts.visibility IN ('PUBLIC', 'FRIENDS')` (only when `friendIds.length > 0`), OR
      3. `posts.authorId IN (followedNonFriendIds) AND posts.visibility = 'PUBLIC'` (only when `followedNonFriendIds.length > 0`).
    - Strictly ordered by `(posts.created_at DESC, posts.id DESC)` using microsecond-safe UTC keyset pagination (`to_char(posts.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` + `encodeTimestampCursor` / `decodeTimestampCursor`) with `LIMIT (limit + 1)`.
    - Hydrates returned rows via batched `hydratePosts` (zero N+1 queries).
  - `GET /api/feed` — `requireApiSession` (`401` if unauthenticated), validates `cursor` & `limit` via `feedQuerySchema`, returns `200 OK` `{ items, nextCursor }` with `Cache-Control: no-store`.
- **Idempotent Post Likes Service & API (`apps/web/src/lib/posts.ts`, `apps/web/src/app/api/posts/[id]/like/route.ts`):**
  - `likePost(deps, actorId, postId)`:
    - Enforces `RATE_LIMIT_POLICIES.postLikesToggle`.
    - Validates `postId` UUID and confirms the post exists and `canViewerSeePost(db, actorId, post)` is `true` (otherwise `404 Not Found` to avoid existence oracle leaks).
    - Performs idempotent `INSERT INTO post_likes (post_id, user_id) VALUES (...) ON CONFLICT (post_id, user_id) DO NOTHING`.
    - Returns `{ postId, liked: true, likesCount }` (live indexed aggregate count).
  - `unlikePost(deps, actorId, postId)`:
    - Enforces `RATE_LIMIT_POLICIES.postLikesToggle`.
    - Validates `postId` UUID and confirms post exists and `canViewerSeePost(db, actorId, post)` is `true` (otherwise `404 Not Found`).
    - Performs idempotent `DELETE FROM post_likes WHERE post_id = :postId AND user_id = :actorId`.
    - Returns `{ postId, liked: false, likesCount }`.
  - `POST /api/posts/[id]/like` & `DELETE /api/posts/[id]/like` — CSRF `assertSameOrigin`, `requireApiSession`, returns `200 OK` `{ postId, liked, likesCount }` with `Cache-Control: no-store`.
- **In-App Repost / Quote-Share Service & API (`apps/web/src/lib/posts.ts`, `apps/web/src/app/api/posts/[id]/share/route.ts`):**
  - `sharePost(deps, actorId, targetPostId, input)`:
    - Enforces `RATE_LIMIT_POLICIES.postsCreate` (keyed by `actorId`).
    - Validates `targetPostId` UUID (`404 Not Found` if invalid or nonexistent).
    - **Reshare Chain Resolution (1-Level Embedding):**
      - If the target post is itself a share (`target.isShare === true`):
        - First check `canViewerSeePost(db, actorId, target)` — if the viewer cannot view the share wrapper post at all, return `404 Not Found`.
        - If `target.sharedPostId === null` (original deleted), throw `AppError.notFound('Original post is no longer available to share.')`.
        - Resolve to the underlying original post row; if missing, throw `404 Not Found`.
      - On the resolved original post: if `resolvedOriginal.visibility !== 'PUBLIC'`, throw **`AppError.forbidden('Only public posts can be shared.')` (`HTTP 403`)**.
    - Validates optional `content` (`<= 5,000` chars, trimmed; normalized to `null` when blank) and `visibility` (`PUBLIC` | `FRIENDS` | `ONLY_ME`, default `'PUBLIC'`).
    - Inserts a new row into `posts` with `authorId: actorId`, `content`, `visibility`, `isShare: true`, `sharedPostId: resolvedOriginal.id`.
    - Post-commit: if `visibility === 'PUBLIC'`, invalidates Redis `cache:profile:<actorUsername>`.
    - Hydrates the newly created share post via `hydratePosts` and fetches the updated `originalSharesCount` for `resolvedOriginal.id`.
  - `POST /api/posts/[id]/share` — CSRF `assertSameOrigin`, `requireApiSession`, Zod body validation (`sharePostBodySchema`), returns `201 Created` `{ post, sharedOriginalPostId, originalSharesCount }` with `Cache-Control: no-store`.
- **Responsive UI Components & Pages (`apps/web`):**
  - **`NewsfeedView` (`apps/web/src/components/posts/newsfeed-view.tsx`):**
    - Replaces the placeholder `EmptyState` + `FeedComposerPanel` on `/feed` (`apps/web/src/app/feed/page.tsx`) with SSR-loaded initial feed (`initialPosts`, `initialNextCursor`) + `PostComposer` at top.
    - Newly created posts and newly created reposts/quote-shares immediately prepend to the feed without full page reload.
    - Supports both automatic intersection-observer infinite scroll (sentinel element near the bottom) AND an explicit accessible `"Load more posts"` button fallback (with loading spinner, inline retryable error banner, and end-of-feed indicator).
    - Friendly empty-state CTA when the feed has zero posts (guiding new users to publish their first post or connect with people on `/friends`).
  - **`SharedPostEmbed` (`apps/web/src/components/posts/shared-post-embed.tsx`):**
    - Renders inside `PostCard` whenever `post.isShare === true`.
    - When `sharedPost.status === 'AVAILABLE'`: bordered inset card showing original author avatar, display name, `@username`, timestamp linking to `/posts/${sharedPost.post.id}`, original post text, and `PostPhotoGrid` (if media present).
    - When `sharedPost.status === 'UNAVAILABLE'`: neutral muted inset card displaying `"Post unavailable"` with a brief accessible explanation (*"This post was deleted or its visibility was changed."*), revealing zero private original metadata.
  - **`SharePostDialog` (`apps/web/src/components/posts/share-post-dialog.tsx`):**
    - Responsive modal (mobile-friendly & desktop-centered) letting an authenticated user repost immediately or add optional quote-share commentary (up to `5,000` chars with counter) and select the share post's audience visibility (`PUBLIC`, `FRIENDS`, `ONLY_ME`).
    - Displays a compact preview of the original `PUBLIC` post being shared.
    - Submits to `POST /api/posts/[targetId]/share`, handles inline validation/rate-limit/403 errors, closes cleanly on success, and notifies parent feed/timeline/detail views so the new share prepends (on `/feed` and own profile) and the original post's share counter increments.
  - **Enhanced `PostCard` (`apps/web/src/components/posts/post-card.tsx`) & `EditPostDialog`:**
    - Interactive **Like / Unlike** button with optimistic toggle (instant visual active state + count update + automatic rollback & inline error feedback on network/server failure; double-click guard while in-flight; `aria-pressed` state).
    - Interactive **Share** control:
      - For shareable `PUBLIC` posts (or share cards wrapping an available `PUBLIC` original post): opens `SharePostDialog` to Repost / Quote-Share, PLUS keeps the **Copy link** button with `"Copied"` feedback (and fallback copy helper).
      - For non-public posts (`FRIENDS`, `ONLY_ME`) or unavailable share cards: in-app Repost / Quote-Share action is not offered (or disabled with clear tooltip `"Only public posts can be shared"`), while Copy Link remains available for authorized viewers.
    - Unauthenticated visitors viewing public `/u/[username]` or `/posts/[id]` see static counts + sign-in link/prompt on Like/Share attempts while Copy Link remains functional.
    - `EditPostDialog` hides the photo attachment controls when `post.isShare === true` so authors edit share commentary and visibility cleanly.
    - Propagate `isAuthenticated` and `onShared` callbacks cleanly across `NewsfeedView`, `ProfileTimeline`, and `PostDetailView`.

### Out of Scope
- Comments CRUD, 3-level nested replies, comment likes, and subtree reply-locking (`P4-S1`).
- User & public post search and Discover People directory (`P3-S4`).
- Real-time in-app notifications (`POST_LIKE`, `POST_SHARE`) and Socket.IO fan-out (`P5-S1`, `P5-S3`).
- Multi-reaction types (Love, Haha, Wow, etc.) — v1 strictly uses binary Like / Unlike.
- Algorithmic/ranked feed sorting — v1 strictly uses reverse-chronological `(created_at DESC, id DESC)`.
- Full dynamic `sitemap.xml`, `robots.txt`, and expanded Open Graph cards (`P6-S1`).

## 3. Functional Requirements

1. **FR-1 — Reverse-Chronological Newsfeed Composition:**
   - Authenticated users visiting `/feed` or calling `GET /api/feed` receive posts in strictly reverse-chronological order (`created_at DESC, id DESC`) comprising:
     - All of the viewer's own posts (`PUBLIC`, `FRIENDS`, `ONLY_ME`).
     - Accepted friends' posts (`PUBLIC` and `FRIENDS` only; never friends' `ONLY_ME` posts).
     - Followed non-friends' posts (`PUBLIC` only; never followed non-friends' `FRIENDS` or `ONLY_ME` posts).
   - Pending friend requests (`status = 'PENDING'`), rejected/unfriended users, and strangers never appear in the feed (unless followed, in which case only `PUBLIC` posts appear).
   - If a user is BOTH an accepted friend AND followed by the viewer, their eligible posts appear **exactly once** (zero duplicates).
2. **FR-2 — Keyset Cursor Pagination Without Duplicates or Skips:**
   - Both `GET /api/feed` and `/feed` initial SSR load use microsecond-precision `(created_at, id)` keyset cursors (`encodeTimestampCursor` / `decodeTimestampCursor`).
   - Paginating through multiple pages (including when multiple posts share the same second or millisecond) returns every eligible post exactly once with zero duplicates and zero skipped items.
   - `nextCursor` is `null` on the final page; invalid/tampered `cursor` query values return `400 Bad Request`.
3. **FR-3 — Idempotent Binary Post Likes:**
   - Authenticated viewers who are authorized to view a post (`canViewerSeePost === true`) can like it via `POST /api/posts/[id]/like` and unlike it via `DELETE /api/posts/[id]/like`.
   - Calling `POST /api/posts/[id]/like` multiple times for an already-liked post succeeds with `200 OK` without duplicating rows or inflating `likesCount`.
   - Calling `DELETE /api/posts/[id]/like` multiple times for a not-liked post succeeds with `200 OK` with `liked: false` and accurate `likesCount`.
   - Every `PostDto` returned by `/api/feed`, `/api/users/[username]/posts`, `/api/posts/[id]`, and post mutations includes accurate `counts.likes` and `viewerHasLiked` hydrated in batched queries (zero N+1 queries).
4. **FR-4 — Optimistic Like UI with Rollback:**
   - Clicking Like / Unlike in `PostCard` updates the active button state (`aria-pressed`) and `counts.likes` immediately without waiting for network latency.
   - In-flight requests are serialized/guarded per card to avoid stale response races; if the API returns an error or fails over the network, the card cleanly reverts `viewerHasLiked` and `counts.likes` to their prior confirmed values and displays an inline accessible error.
5. **FR-5 — In-App Repost & Quote-Share (`PUBLIC` Posts Only):**
   - Authenticated users can repost (empty commentary) or quote-share (commentary up to `5,000` trimmed chars) any `PUBLIC` post via `POST /api/posts/[id]/share`, choosing the new share post's own visibility (`PUBLIC`, `FRIENDS`, or `ONLY_ME`; default `'PUBLIC'`).
   - Attempting to share a `FRIENDS` or `ONLY_ME` post is strictly rejected by the server with **`403 Forbidden`**.
   - Attempting to share a share post whose original post is still `PUBLIC` creates a 1-level share referencing the original `PUBLIC` post (preventing deeply nested share chains). If the underlying original post was deleted (`shared_post_id IS NULL`), the API returns `404 Not Found`; if the underlying original post is no longer `PUBLIC`, the API returns `403 Forbidden`.
   - Reshares count toward the original post's `counts.shares` and appear in feeds, profile timelines, and `/posts/[id]` detail pages subject to the reshare post's own `visibility`.
6. **FR-6 — Graceful `"Post unavailable"` Embedded Card:**
   - Every share post (`is_share === true`) hydrates `sharedPost`:
     - If `shared_post_id IS NULL` (original post was deleted or original author deleted their account) OR the referenced original post's current `visibility !== 'PUBLIC'` (author edited visibility from `PUBLIC` to `FRIENDS` or `ONLY_ME`), `hydratePosts` returns `sharedPost: { status: 'UNAVAILABLE' }` with **zero** original author, text, or media fields in the JSON/HTML payload.
     - `SharedPostEmbed` renders a clean `"Post unavailable"` inset card across `/feed`, `/u/[username]`, and `/posts/[id]`.
     - If the original author later changes visibility back to `PUBLIC` (while the original post still exists), the embedded card automatically resolves again because `shared_post_id` remains intact.
7. **FR-7 — Copy Shareable Link:**
   - Every `PostCard` (authenticated or public visitor) provides a working Copy Link control copying `${origin}/posts/${post.id}` with accessible `"Copied"` confirmation feedback (and graceful fallback if `navigator.clipboard` is unavailable).
8. **FR-8 — Editing & Deleting Share Posts:**
   - Share post authors can edit their quote-share commentary (including clearing it to `null` to turn a quote-share into a plain repost) and change their share post's visibility via `PATCH /api/posts/[id]`, but cannot attach images (`mediaAssetIds` must be omitted or empty; non-empty returns `400 Bad Request`).
   - Share post authors can delete their share post via `DELETE /api/posts/[id]`, which removes only the share post and leaves the original post untouched.

## 4. Data & Interface Contracts

### Database Entities (Existing — Zero Schema Migration Required)
All tables, columns, constraints, and indexes required for `P3-S3` were already created in `P1-S2` (`packages/db/src/schema/posts.ts` & `packages/db/src/schema/social.ts`):
- `posts`: `id`, `author_id`, `content`, `visibility`, `is_share`, `shared_post_id` (`ON DELETE SET NULL`), `edited_at`, `created_at`, `updated_at`; constraints `posts_content_length_check`, `posts_share_flag_check`, `posts_no_self_share_check`; indexes `posts_author_created_id_idx`, `posts_author_vis_created_id_idx`, `posts_shared_post_id_idx`.
- `post_likes`: composite PK `(post_id, user_id)`, `created_at`; index `post_likes_user_created_idx`.
- `friendships` & `follows`: queried via `getAcceptedFriendIds` and `getFollowingIds` (`apps/web/src/lib/social-relationships.ts`).

### Shared Zod Schemas (`packages/shared/src/schemas/post.ts`)
- `feedQuerySchema`:
  - `cursor`: `z.string().trim().min(1).max(256).optional()`
  - `limit`: `z.coerce.number().int().min(1).max(50).default(20)`
- `sharePostBodySchema`:
  - `content`: optional trimmed string `<= 5,000` chars or `null`
  - `visibility`: `postVisibilitySchema.default('PUBLIC')`
  - `.strict()` (rejects unexpected keys such as `mediaAssetIds`)

### Extended `PostDto` Contract (`apps/web/src/lib/post-types.ts`)
```ts
export interface SharedPostPreviewDto {
  id: string;
  author: PostAuthorDto;
  content: string | null;
  visibility: 'PUBLIC';
  media: PostMediaDto[];
  editedAt: string | null;
  createdAt: string;
}

export type SharedPostState =
  | { status: 'AVAILABLE'; post: SharedPostPreviewDto }
  | { status: 'UNAVAILABLE' };

export interface PostDto {
  id: string;
  author: PostAuthorDto;
  content: string | null;
  visibility: PostVisibility;
  isShare: boolean;
  sharedPostId: string | null;
  sharedPost: SharedPostState | null;
  media: PostMediaDto[];
  counts: {
    likes: number;
    comments: number;
    shares: number;
  };
  viewerHasLiked: boolean;
  isAuthor: boolean;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
```
*(Note: When `sharedPost.status === 'UNAVAILABLE'`, `PostDto.sharedPostId` is serialized as `null` when the original post's visibility was restricted to non-public as well, so non-public original post UUIDs are not leaked inside share DTOs.)*

### API Endpoints (`apps/web/src/app/api/`)

| Method & Path | Auth & Security | Request | Success Response | Error Responses |
|---|---|---|---|---|
| `GET /api/feed` | `requireApiSession`, `Cache-Control: no-store` | Query: `cursor?`, `limit?` (`1..50`, default `20`) | `200 OK`: `{ items: PostDto[], nextCursor: string \| null }` | `400` (bad cursor/limit), `401` |
| `POST /api/posts/[id]/like` | `assertSameOrigin`, `requireApiSession`, `postLikesToggle` RL, `Cache-Control: no-store` | Path: `id` (UUID) | `200 OK`: `{ postId: string, liked: true, likesCount: number }` | `401`, `403` (CSRF), `404` (missing/invalid/unauthorized post), `429` |
| `DELETE /api/posts/[id]/like` | `assertSameOrigin`, `requireApiSession`, `postLikesToggle` RL, `Cache-Control: no-store` | Path: `id` (UUID) | `200 OK`: `{ postId: string, liked: false, likesCount: number }` | `401`, `403` (CSRF), `404` (missing/invalid/unauthorized post), `429` |
| `POST /api/posts/[id]/share` | `assertSameOrigin`, `requireApiSession`, `postsCreate` RL, `Cache-Control: no-store` | Path: `id` (UUID); JSON `{ content?: string \| null, visibility?: PostVisibility }` | `201 Created`: `{ post: PostDto, sharedOriginalPostId: string, originalSharesCount: number }` | `400` (invalid body / >5,000 chars), `401`, `403` (CSRF or target post is not `PUBLIC`), `404` (target or original deleted/missing), `429` |

## 5. Edge Cases, Error Handling & Security

- **Zero Visibility Escalation in Newsfeed:**
  - A user who follows Alice (without being an accepted friend) MUST NEVER see Alice's `FRIENDS` or `ONLY_ME` posts in `/api/feed`.
  - A user who has a `PENDING` friend request with Alice MUST NEVER see Alice's `FRIENDS` posts.
  - Unfriending Alice immediately excludes Alice's `FRIENDS` posts from subsequent feed queries while preserving Alice's `PUBLIC` posts if the viewer still follows her.
- **Zero Private Metadata Leakage in Embedded Share Cards:**
  - When Alice shares Bob's `PUBLIC` post and Bob later changes that post to `FRIENDS` or `ONLY_ME` (or deletes it), `hydratePosts` strips ALL original post fields (`author`, `content`, `media`, `createdAt`, `sharedPostId`) and returns `sharedPost: { status: 'UNAVAILABLE' }`. Neither the API JSON nor the SSR HTML contains any trace of Bob's restricted post.
- **Non-Public Reshare Rejection (`HTTP 403`):**
  - Direct API calls to `POST /api/posts/[id]/share` targeting a `FRIENDS` or `ONLY_ME` post (whether by the author, a friend, or another authenticated user) are strictly rejected with `403 Forbidden`.
  - Direct API calls to `POST /api/posts/[id]/share` targeting a `FRIENDS`/`ONLY_ME` share wrapper owned by another non-friend user return `404 Not Found` (preventing private share existence probing).
- **Like Authorization & Existence Oracle Prevention:**
  - Attempting to `POST` or `DELETE` `/api/posts/[id]/like` on a `FRIENDS` or `ONLY_ME` post the caller is not authorized to view returns `404 Not Found` (identical to nonexistent UUIDs), never leaking whether the post exists.
- **Zero N+1 Query Guarantee:**
  - `hydratePosts` executes a bounded, constant number of SQL queries regardless of page size (1, 10, 20, or 50 posts):
    1. Batch fetch referenced `sharedPosts` rows (only if any row has `isShare && sharedPostId`, 1 query).
    2. Batch fetch all distinct authors (`rawPosts` + available `PUBLIC` `sharedPosts`) using `PUBLIC_USER_COLUMNS` (1 query).
    3. Batch fetch all attached `media_assets` (`rawPosts` + available `PUBLIC` `sharedPosts`) ordered by `display_order ASC` (1 query).
    4. Batch aggregate counts (`post_likes`, `comments`, `posts.shared_post_id`) (3 queries in parallel).
    5. Batch fetch viewer's `post_likes` rows for `rawPosts` (1 query when `viewerId` is present; 0 when unauthenticated).
  - Total: at most 7 batched queries for an entire 20-post feed page (constant $O(1)$ query count).
- **CSRF, XSS & Error Sanitization:**
  - All mutating endpoints (`POST`/`DELETE /api/posts/[id]/like`, `POST /api/posts/[id]/share`) enforce `assertSameOrigin` and `requireApiSession`.
  - User-authored quote-share commentary renders exclusively via React JSX text escaping (`whitespace-pre-wrap break-words`, zero `dangerouslySetInnerHTML`).
  - All errors flow through `handleApiError` (sanitized JSON, zero stack traces or SQL details, `Cache-Control: no-store`).
- **Responsive & Accessible UI States:**
  - All feed cards, embedded shared cards, photo grids, action bars, and `SharePostDialog` fit cleanly within 390px mobile viewports (zero horizontal overflow) and desktop 3-column `AppShell`, in both Light and Dark modes.
  - Like toggle exposes `aria-pressed={viewerHasLiked}` and descriptive `aria-label`; Share dialog traps focus via Radix `Dialog`; error banners use `role="alert"`; infinite scroll is paired with an accessible `"Load more posts"` button fallback.

## 6. Acceptance Criteria
- [ ] **AC-1 (Newsfeed Composition & Visibility Isolation):** Authenticated `/feed` and `GET /api/feed` display the viewer's own posts (`PUBLIC`, `FRIENDS`, `ONLY_ME`), accepted friends' `PUBLIC` and `FRIENDS` posts, and followed non-friends' `PUBLIC` posts only—strictly excluding followed non-friends' `FRIENDS`/`ONLY_ME` posts, friends' `ONLY_ME` posts, and pending/unrelated users' posts, with zero duplicate posts when an author is both a friend and followed.
- [ ] **AC-2 (Cursor Pagination Integrity):** Paginating `GET /api/feed` across multiple pages using `nextCursor` returns posts in reverse-chronological `(created_at DESC, id DESC)` order with zero duplicate or skipped items, returns `nextCursor: null` on the final page, and rejects malformed cursors with `400 Bad Request`.
- [ ] **AC-3 (Idempotent Post Likes & Zero N+1 Hydration):** Authenticated authorized viewers can like (`POST /api/posts/[id]/like`) and unlike (`DELETE /api/posts/[id]/like`) posts idempotently with accurate `likesCount` and `viewerHasLiked` hydrated in constant batched query count (zero N+1 queries); unauthorized viewers attempting to like/unlike restricted posts receive `404 Not Found`.
- [ ] **AC-4 (Optimistic Like UX):** `PostCard` provides an accessible binary Like / Unlike toggle (`aria-pressed`) with immediate optimistic state/count updates and clean rollback + error feedback on failure.
- [ ] **AC-5 (In-App Repost / Quote-Share Authorization):** Authenticated users can repost or quote-share `PUBLIC` posts (with optional commentary `<= 5,000` chars and configurable visibility `PUBLIC`/`FRIENDS`/`ONLY_ME`) via `POST /api/posts/[id]/share` (`201 Created`) and the `SharePostDialog` UI; attempting to share a `FRIENDS` or `ONLY_ME` post is strictly rejected with `403 Forbidden`; resharing a share of a `PUBLIC` post resolves cleanly to the original `PUBLIC` post (1-level embedding).
- [ ] **AC-6 (`"Post unavailable"` Fallback & Privacy):** Deleting an original post OR changing its visibility from `PUBLIC` to `FRIENDS`/`ONLY_ME` immediately causes all reshare cards referencing it to return `sharedPost: { status: 'UNAVAILABLE' }` (stripping all private original post fields from JSON/HTML) and render `"Post unavailable"` in the UI.
- [ ] **AC-7 (Copy Link, Feed Live Updates & Responsive UI):** `PostCard` provides a working Copy Link control with confirmation feedback; `/feed` renders SSR initial posts, prepends newly published posts and reshares live, supports load-more/infinite scroll, and passes automated unit, integration (PostgreSQL + Redis), component, and desktop + mobile Playwright E2E tests (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm web:test:integration`, `pnpm test:e2e`).
