---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T08:59:40Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P4-S1 — 3-Level Nested Comments, Likes, Soft-Delete & Subtree Reply-Locking

## 1. Traceability
- **Roadmap Phase:** `PHASE-4` (*Nested Comments & Reply Management*)
- **Specification ID:** `P4-S1` (`comments-nested-replies-locking`)
- **Depends On:** `P3-S2` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 3 (Unauthenticated visitor read-only boundary on `PUBLIC` posts vs authenticated user commenting & post-author moderation rights)
  - `docs/context/project-context.md` Section 4.3 (Comments & Nested Replies: 2,000-char max, 3 nesting levels, level-3 reply attachment, comment likes, author edit, comment-author + post-author deletion, leaf hard-delete vs parent `[Comment deleted]` soft-delete, and frontend + backend subtree `repliesDisabled` enforcement)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (Server-side Zod validation, parameterized Drizzle queries, Redis rate limiting, CSRF/origin validation, XSS-safe UGC rendering, cursor-based pagination, zero N+1 batched queries)
  - `docs/database/architecture.md` Section 2.3 (`comments` & `comment_likes` tables), Section 3.1 (#3 Nested Comment Thread Retrieval & Subtree Reply-Lock Check), Section 4.1 (Comment depth & soft-delete CHECK constraints), Section 5.1 (`comments_post_depth_created_idx`, `comments_root_created_idx`, `comments_parent_id_idx`, `comment_likes` PK), Section 5.2 (Keyset cursor pagination — zero `OFFSET`)
  - `.agentic/memory/decisions.md` `ADR-004`, `ADR-005`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P4-S1`)

## 2. Objective & Scope

### Objective
Deliver the complete 3-level nested comment system on posts—supporting comment creation, replies up to 3 levels (with level-3 replies attaching cleanly at level 3 under the same level-2 parent), idempotent binary comment likes, comment-author editing, comment-author & post-author deletion (leaf hard-delete vs parent `"[Comment deleted]"` soft-delete with orphaned tombstone cleanup), and O(1) subtree `repliesDisabled` reply-locking enforced consistently in both the UI and backend APIs.

### In Scope
- **Shared Validation & Rate-Limit Contracts (`packages/shared`):**
  - Reuse and verify `createCommentSchema` (`content` trimmed `1..2,000` chars, optional nullable `parentCommentId` UUID), `editCommentSchema` (`content` trimmed `1..2,000` chars), and `toggleRepliesDisabledSchema` (`repliesDisabled: boolean`) in `packages/shared/src/schemas/comment.ts`.
  - Add `listCommentsQuerySchema` in `packages/shared/src/schemas/comment.ts` (`cursor` optional `1..256`, coerced `limit` `1..50` default `LIMITS.DEFAULT_PAGE_SIZE = 20`) and export it from `@repo/shared`.
  - Reuse `RATE_LIMIT_POLICIES.commentsCreate` (`40` requests / `10 min`, `failureMode: 'open'`, scope `'comments:create'`) and add `RATE_LIMIT_POLICIES.commentLikesToggle` (`120` requests / `10 min`, `failureMode: 'open'`, scope `'comments:likes'`) in `packages/shared/src/server/rate-limiter.ts`.
- **Comments Domain Service & Types (`apps/web/src/lib/comments.ts`, `apps/web/src/lib/comment-types.ts`, `apps/web/src/lib/comment-route-handlers.ts`):**
  - **Batch Thread Retrieval (`listPostComments`):**
    - Authorizes access via `canViewerSeePost(db, viewerId, post)` (`404 Not Found` if post does not exist or viewer is unauthorized). Unauthenticated visitors may read comments on `PUBLIC` posts.
    - Fetches cursor-paginated top-level comments (`depth = 1`) ordered by `(created_at ASC, id ASC)` using microsecond-safe forward keyset cursor pagination (`encodeTimestampCursor` / `decodeTimestampCursor`, zero `OFFSET`), backed by `comments_post_depth_created_idx`.
    - Batch-fetches all descendant replies (`root_comment_id IN (:topLevelIds)`) ordered by `(created_at ASC, id ASC)` in **1 query** via `comments_root_created_idx`.
    - Batch-fetches authors (strictly via `PUBLIC_USER_COLUMNS` — zero `email` exposure), `comment_likes` aggregate counts, and viewer's `comment_likes` rows in parallel (constant `<= 7` queries total, zero N+1).
    - Assembles the 3-level tree (`depth 1` → `replies: depth 2[]` → `replies: depth 3[]`) in memory and computes per-node viewer flags (`effectiveRepliesDisabled`, `isReplyLockedForViewer`, `canEdit`, `canDelete`, `canToggleRepliesDisabled`, `viewerHasLiked`, `likesCount`).
  - **Create Comment & Nested Reply (`createComment`):**
    - Enforces `canViewerSeePost(db, actorId, post)` (`404` if unauthorized/missing) and `RATE_LIMIT_POLICIES.commentsCreate` (`429` with `Retry-After`).
    - For replies (`parentCommentId` supplied):
      - Looks up `targetComment` scoped to `postId` (`404 Not Found` if missing or belongs to a different post).
      - Rejects replies to soft-deleted comments (`targetComment.deletedAt !== null` → `400 Bad Request`).
      - Executes O(1) subtree reply-lock check querying `comments WHERE id IN (target.id, target.parentCommentId, target.rootCommentId)` (1–3 PK rows). If ANY row has `repliesDisabled === true && row.authorId !== actorId` → rejects with **`403 Forbidden`**.
      - Computes nesting coordinates: `effectiveParentId = target.depth === 3 ? target.parentCommentId : target.id`, `effectiveRootId = target.rootCommentId ?? target.id`, `effectiveDepth = Math.min(target.depth + 1, 3)`.
  - **Edit Comment (`editComment`):**
    - Verifies comment exists and viewer can see its post (`404` otherwise).
    - Enforces comment-author-only authority (`comment.authorId === actorId`; **`403 Forbidden`** for all others, including the post author).
    - Rejects soft-deleted comments (`400 Bad Request`).
    - Updates `content`, `editedAt = now()`, `updatedAt = now()`.
  - **Toggle Subtree Reply-Locking (`setCommentRepliesDisabled`):**
    - Verifies comment exists and viewer can see its post (`404` otherwise).
    - Enforces comment-author-only authority (`comment.authorId === actorId`; **`403 Forbidden`** for all others, including the post author).
    - Rejects soft-deleted comments (`400 Bad Request`).
    - Updates `repliesDisabled` and `updatedAt = now()` without modifying `editedAt`.
  - **Delete Comment (`deleteComment`):**
    - Verifies comment exists (`404` if missing).
    - Authorizes `comment.authorId === actorId || post.authorId === actorId` (if neither: returns `404` if viewer cannot see the post, or **`403 Forbidden`** if viewer can see the post).
    - Rejects already-soft-deleted placeholders (`comment.deletedAt !== null` → `400 Bad Request`).
    - Executes inside a PostgreSQL transaction locking the target row (`FOR UPDATE`):
      - Checks child existence via `comments_parent_id_idx` (`WHERE parent_comment_id = :commentId LIMIT 1`).
      - **Zero children (leaf):** Hard-deletes the comment row (cascading its `comment_likes`) and prunes any now-childless soft-deleted ancestors bottom-up (L2 then L1) so empty `[Comment deleted]` tombstones are not left stranded.
      - **Has children (parent):** Soft-deletes the comment (`author_id = NULL, content = NULL, deleted_at = now(), updated_at = now()`) and removes all `comment_likes` on that comment so the `[Comment deleted]` placeholder preserves child replies with likes and replies disabled.
  - **Idempotent Comment Likes (`likeComment` / `unlikeComment`):**
    - Enforces `canViewerSeePost(db, actorId, post)` (`404` if unauthorized/missing) and `RATE_LIMIT_POLICIES.commentLikesToggle` (`429`).
    - Rejects soft-deleted comments (`400 Bad Request`).
    - Idempotent `INSERT ... ON CONFLICT DO NOTHING` / `DELETE` on `comment_likes`, returning authoritative `{ commentId, liked, likesCount }`.
  - **Active Comment Count Consistency (`apps/web/src/lib/posts.ts`):**
    - Update `hydratePosts` comment count aggregate to filter `isNull(comments.deletedAt)` so soft-deleted `[Comment deleted]` placeholders do not inflate active comment counts and both leaf hard-deletes and parent soft-deletes decrement `post.counts.comments` accurately.
- **API Route Handlers (`apps/web/src/app/api/`):**
  - `GET /api/posts/[id]/comments` & `POST /api/posts/[id]/comments`
  - `PATCH /api/comments/[id]` & `DELETE /api/comments/[id]`
  - `PATCH /api/comments/[id]/replies-disabled`
  - `POST /api/comments/[id]/like` & `DELETE /api/comments/[id]/like`
  - All state-changing endpoints enforce `assertValidOrigin(request)`, `requireApiSession()`, Zod validation, `handleApiError`, and `Cache-Control: no-store`.
- **Responsive UI Components & Post Integration (`apps/web`):**
  - `CommentSection` (`apps/web/src/components/comments/comment-section.tsx`): top-level comment composer (or sign-in CTA for unauthenticated visitors on `PUBLIC` posts), 3-level nested comment tree, `"Load more comments"` cursor pagination, empty state, and live `onCommentsCountChange` callback.
  - `CommentItem` (`apps/web/src/components/comments/comment-item.tsx`): recursive up-to-3-level renderer with touch-friendly mobile/desktop indentation, safe text rendering, `"[Comment deleted]"` placeholder rendering (preserving nested replies), optimistic Like/Unlike toggle, inline reply composer (with `"Replying to @username"` context), inline edit form, `Disable replies` / `Enable replies` author toggle, visible disabled-reply indicators across the locked comment and descendants, and delete confirmation dialog (`DeleteCommentDialog`).
  - Integrate `<CommentSection />` into `/posts/[id]` (`apps/web/src/app/posts/[id]/page.tsx` SSR-preloading initial comments + `PostDetailView` replacing the Phase 4 placeholder under `#comments`).
  - Upgrade `PostCard` (`apps/web/src/components/posts/post-card.tsx`) to link its comment count and a dedicated `Comment` action button directly to `/posts/[id]#comments` (or focus the comment composer when already on `/posts/[id]`), keeping mobile `375px` layout overflow-free.

### Out of Scope
- Real-time comment push updates via Socket.IO (comment creation is standard HTTP request/response in v1).
- In-app notifications for `POST_COMMENT`, `COMMENT_REPLY`, and `COMMENT_LIKE` (implemented in `P5-S3`).
- Comment image/media attachments (comments are strictly text-only, max 2,000 characters; image uploads are limited to posts and avatars per Project Context Section 4.10).
- Multi-reaction types (v1 uses binary Like/Unlike only), comment sorting modes (e.g., "Top comments"), `@mention` autocomplete/linking, or comment pinning.
- Comment search indexing or platform-wide moderation/reporting tools (deferred to v2).

## 3. Functional Requirements

1. **Post Visibility Inheritance:**
   - Reading or writing comments and liking comments on a post MUST inherit the exact visibility rules of the parent post (`canViewerSeePost`):
     - `PUBLIC` post: readable by everyone (including unauthenticated visitors); writable/likeable by any authenticated user.
     - `FRIENDS` post: readable/writable/likeable only by the post author and accepted mutual friends (`friendships.status = 'ACCEPTED'`). One-way followers and strangers receive **`404 Not Found`**.
     - `ONLY_ME` post: readable/writable/likeable only by the post author; all other users receive **`404 Not Found`**.
2. **Comment Creation & 3-Level Nesting Rules:**
   - Comment body MUST be trimmed and contain `1..2,000` characters (`400 Bad Request` when empty, whitespace-only, or `> 2,000` chars).
   - Top-level comment (`parentCommentId` omitted or `null`): stored with `depth = 1`, `parent_comment_id = NULL`, `root_comment_id = NULL`.
   - Reply to a Level-1 comment `T`: stored with `depth = 2`, `parent_comment_id = T.id`, `root_comment_id = T.id`.
   - Reply to a Level-2 comment `T`: stored with `depth = 3`, `parent_comment_id = T.id`, `root_comment_id = T.root_comment_id`.
   - Reply triggered on a Level-3 comment `T`: stored with `depth = 3`, `parent_comment_id = T.parent_comment_id`, `root_comment_id = T.root_comment_id` (attaching cleanly at Level 3 under the same Level-2 parent).
   - Replies to soft-deleted comments (`target.deleted_at IS NOT NULL`) MUST be rejected with **`400 Bad Request`**.
   - Replies referencing a `parentCommentId` that does not exist or belongs to a different post MUST be rejected with **`404 Not Found`**.
3. **Subtree `repliesDisabled` Enforcement (Frontend + Backend):**
   - Only the author of an active (non-deleted) comment can toggle `repliesDisabled` (`true` / `false`) on that comment (`403 Forbidden` for any other user, including the post author; `400 Bad Request` if soft-deleted).
   - When `repliesDisabled = true` on a comment `C`:
     - All existing descendant replies remain visible (read-only for others).
     - Any user other than `C.author_id` attempting to reply to `C` OR to any descendant of `C` (Level 2 or Level 3) MUST be blocked both in the UI (Reply control hidden + disabled-replies indicator shown) and in the backend API (**`403 Forbidden`**).
     - The backend check MUST inspect `comments WHERE id IN (target.id, target.parent_comment_id, target.root_comment_id)` (1–3 PK rows). If ANY row in that chain satisfies `row.replies_disabled === true && row.author_id !== actorId`, the request MUST fail with **`403 Forbidden`**.
     - The author of `C` can still reply to `C` (and to descendants not locked by a different author) and can re-enable replies (`repliesDisabled = false`) at any time.
     - Note: If a comment `C` was locked by Author A and a Level-2 reply `R` under `C` was also locked by Author B, Author A can still reply to `C` (depth 2) but is blocked from replying to `R` (locked by B), and Author B is blocked from replying to `R` or `C` (locked by A).
4. **Comment Editing:**
   - Only the comment author may edit an active comment's text (`403 Forbidden` for non-authors, including the post author; `400 Bad Request` if soft-deleted).
   - Successful edits update `content` (trimmed `1..2,000` chars), set `edited_at = now()`, and display a `· Edited` indicator in the UI.
5. **Comment Deletion Authority & Hybrid Leaf/Parent Semantics:**
   - Both the **comment author** and the **post author** are authorized to delete an active comment on a post. Any other authenticated user who can see the post receives **`403 Forbidden`** (or `404 Not Found` if they cannot see the post).
   - Inside an atomic transaction locking the target comment row:
     - **Leaf comment (zero child rows with `parent_comment_id = target.id`):** Hard-deleted (`DELETE FROM comments`), automatically cascading `comment_likes`. Any immediate soft-deleted parent (and grandparent) that now has zero remaining children is pruned in the same transaction.
     - **Parent comment (≥ 1 child row with `parent_comment_id = target.id`):** Soft-deleted (`author_id = NULL`, `content = NULL`, `deleted_at = now()`), removing its `comment_likes` while preserving all child replies. UI renders `"[Comment deleted]"` with author identity removed and Like/Reply/Edit/Delete controls disabled.
   - Attempting to delete an already soft-deleted placeholder returns **`400 Bad Request`** (for post author) or **`403 Forbidden`** (for unauthorized users who can view the post).
6. **Comment Likes:**
   - Authenticated users authorized to view the post can idempotently Like (`POST /api/comments/[id]/like`) and Unlike (`DELETE /api/comments/[id]/like`) any active comment.
   - Liking/unliking a soft-deleted comment returns **`400 Bad Request`**.
   - Repeated `POST` or `DELETE` requests succeed idempotently (`200 OK`) with accurate `liked` and `likesCount` values.
7. **Batch Thread Hydration & Keyset Cursor Pagination:**
   - `GET /api/posts/[id]/comments` paginates top-level (`depth = 1`) comments in chronological order `(created_at ASC, id ASC)` via opaque keyset cursor (`encodeTimestampCursor` / `decodeTimestampCursor`).
   - All replies belonging to the returned page of top-level comments are fetched in a single batched query via `root_comment_id IN (:topLevelIds)` and assembled into the 3-level nested structure in memory (constant query count, zero N+1).
   - Malformed or tampered cursors return **`400 Bad Request`**.
8. **Responsive UI & Accessibility:**
   - `/posts/[id]` renders SSR-hydrated initial comments inside `<section id="comments" aria-label="Comments">`, supporting Light & Dark modes and `375px` mobile viewports without horizontal overflow.
   - All buttons (`Like`, `Reply`, `Edit`, `Disable replies`, `Delete`, `Load more comments`) have accessible labels, keyboard navigation, `aria-pressed` on like toggles, and inline `role="alert"` error feedback.

## 4. Data & Interface Contracts

### 4.1 Database Schema & Indexes (Existing from `P1-S2` — No Migration Needed)
- Uses existing `comments` and `comment_likes` tables in `packages/db/src/schema/comments.ts` (`docs/database/architecture.md` Section 2.3 & Section 4.1):
  - `comments`: `id`, `post_id`, `author_id` (nullable), `parent_comment_id` (nullable), `root_comment_id` (nullable), `depth` (`1..3`), `content` (nullable, `<= 2,000` chars), `replies_disabled` (`boolean`, default `false`), `edited_at`, `deleted_at`, `created_at`, `updated_at`.
  - Existing DB CHECK constraints enforce `depth BETWEEN 1 AND 3`, hierarchy consistency (`depth = 1` ↔ null parent/root; `depth > 1` ↔ non-null parent/root), `char_length(content) <= 2000`, and soft-delete integrity (`deleted_at IS NULL` ↔ non-null content & author; `deleted_at IS NOT NULL` ↔ null content).
  - Existing indexes used directly: `comments_post_depth_created_idx`, `comments_root_created_idx`, `comments_parent_id_idx`, and `comment_likes` composite PK `(comment_id, user_id)`.
- Public author projections MUST strictly use `PUBLIC_USER_COLUMNS` from `@repo/db` (never selecting or returning `email` or auth fields).

### 4.2 Shared Schemas & DTO Contracts

#### Shared Validation (`packages/shared/src/schemas/comment.ts`)
- `createCommentSchema`: `{ content: string (trimmed 1..2000), parentCommentId?: uuid | null }`
- `editCommentSchema`: `{ content: string (trimmed 1..2000) }`
- `toggleRepliesDisabledSchema`: `{ repliesDisabled: boolean }`
- `listCommentsQuerySchema`: `{ cursor?: string (1..256), limit: coerced int 1..50 default 20 }`

#### Browser-Safe DTOs (`apps/web/src/lib/comment-types.ts`)
```ts
export interface CommentAuthorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface CommentNodeDto {
  id: string;
  postId: string;
  parentCommentId: string | null;
  rootCommentId: string | null;
  depth: 1 | 2 | 3;
  author: CommentAuthorDto | null; // null when isDeleted === true
  content: string | null; // null when isDeleted === true
  isDeleted: boolean;
  repliesDisabled: boolean; // this comment's own toggle state
  effectiveRepliesDisabled: boolean; // true if self or any ancestor has repliesDisabled === true
  isReplyLockedForViewer: boolean; // true if self or any ancestor has repliesDisabled === true && authorId !== viewerId
  likesCount: number;
  viewerHasLiked: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canToggleRepliesDisabled: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  replies: CommentNodeDto[];
}

export interface PaginatedCommentsResponse {
  items: CommentNodeDto[];
  nextCursor: string | null;
  totalCommentsCount: number;
}
```

### 4.3 HTTP API Endpoints

| Method & Path | Auth & CSRF | Request | Success Response | Key Error Statuses |
|---|---|---|---|---|
| `GET /api/posts/[id]/comments` | Optional session | Query: `cursor?`, `limit?` (`1..50`, default `20`) | `200 OK` `{ items: CommentNodeDto[], nextCursor: string \| null, totalCommentsCount: number }` | `400` invalid UUID/query/cursor, `404` post missing or unauthorized |
| `POST /api/posts/[id]/comments` | Session + Origin + RL (`commentsCreate`) | JSON: `{ content, parentCommentId? }` | `201 Created` `{ comment: CommentNodeDto, postCommentsCount: number }` | `400` invalid body or deleted parent, `401`, `403` subtree reply-locked or CSRF, `404` post or parent comment not found on post, `429` |
| `PATCH /api/comments/[id]` | Session + Origin | JSON: `{ content }` | `200 OK` `{ comment: CommentNodeDto }` | `400` invalid body or deleted comment, `401`, `403` non-author or CSRF, `404` comment/post not found or inaccessible |
| `PATCH /api/comments/[id]/replies-disabled` | Session + Origin | JSON: `{ repliesDisabled: boolean }` | `200 OK` `{ comment: CommentNodeDto }` | `400` invalid body or deleted comment, `401`, `403` non-author or CSRF, `404` comment/post not found or inaccessible |
| `DELETE /api/comments/[id]` | Session + Origin | — | `200 OK` `{ mode: 'HARD_DELETED', commentId, prunedAncestorIds, postCommentsCount }` or `{ mode: 'SOFT_DELETED', commentId, comment: CommentNodeDto, postCommentsCount }` | `400` invalid UUID or already soft-deleted, `401`, `403` neither comment nor post author (when post visible) or CSRF, `404` comment missing or post inaccessible |
| `POST /api/comments/[id]/like` | Session + Origin + RL (`commentLikesToggle`) | — | `200 OK` `{ commentId, liked: true, likesCount: number }` | `400` invalid UUID or deleted comment, `401`, `403` CSRF, `404` comment/post not found or inaccessible, `429` |
| `DELETE /api/comments/[id]/like` | Session + Origin + RL (`commentLikesToggle`) | — | `200 OK` `{ commentId, liked: false, likesCount: number }` | `400` invalid UUID or deleted comment, `401`, `403` CSRF, `404` comment/post not found or inaccessible, `429` |

All responses include `Cache-Control: no-store`.

## 5. Edge Cases, Error Handling & Security
- **Direct API Bypass of `repliesDisabled`:** Attackers sending raw `POST /api/posts/[id]/comments` with `parentCommentId` set to a locked Level-1 comment, OR to a Level-2 child under a locked Level-1 comment, OR to a Level-3 grandchild under a locked Level-1/Level-2/Level-3 comment MUST all receive `403 Forbidden` via the O(1) ancestor check.
- **Cross-Post Reply Injection:** Supplying a `parentCommentId` that exists on Post B while posting to `/api/posts/[postA]/comments` MUST fail with `404 Not Found` (preventing thread corruption and private-post comment probing).
- **Private Post Anti-Enumeration:** Unauthenticated users, strangers, and one-way followers attempting to read, create, edit, lock, delete, or like comments on a `FRIENDS` or `ONLY_ME` post receive `404 Not Found` (never leaking post existence).
- **Concurrent Delete vs Reply Race:** Locking the target comment row (`FOR UPDATE`) during deletion ensures a concurrent delete does not violate the soft-delete invariant or silently orphan an active reply.
- **Orphaned Soft-Deleted Ancestor Cleanup:** Hard-deleting the last remaining child under a soft-deleted `[Comment deleted]` parent (or grandparent) cleans up the empty tombstone in the same transaction so the thread stays tidy and consistent with `deleted_at` semantics.
- **Zero Private Data Leakage:** Comment author projections strictly use `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`) and never include `email` or auth provider metadata. Soft-deleted comments return `author: null`, `content: null`, `isDeleted: true`.
- **XSS & Injection Safety:** Comment text is rendered exclusively as React text nodes (`whitespace-pre-wrap break-words`, zero `dangerouslySetInnerHTML`); all SQL queries use Drizzle parameterized bindings.
- **Rate Limiting & Sanitized Errors:** `POST /api/posts/[id]/comments` enforces `RATE_LIMIT_POLICIES.commentsCreate` and comment like toggles enforce `RATE_LIMIT_POLICIES.commentLikesToggle`, returning HTTP `429` with `Retry-After` and `X-RateLimit-*` headers. All errors pass through `handleApiError` so stack traces and internal SQL errors never leak.

## 6. Acceptance Criteria
- [ ] **AC-1 (3-Level Nesting & L3 Attachment):** Authenticated users authorized to view a post can create top-level comments (Level 1, max 2,000 chars), replies (Level 2), and replies-to-replies (Level 3); triggering a reply on a Level-3 comment attaches cleanly at Level 3 under the same Level-2 parent (never exceeding `depth = 3`).
- [ ] **AC-2 (Subtree `repliesDisabled` Enforcement — UI + Backend):** When a comment author sets `repliesDisabled = true` on a comment, existing replies remain visible, other users are blocked from replying to that comment AND any of its Level-2/Level-3 descendants in both the UI and backend API (`403 Forbidden` on direct API bypass attempts), while the author who disabled replies can still reply and can re-enable replies at any time; non-authors attempting to toggle `repliesDisabled` receive `403 Forbidden`.
- [ ] **AC-3 (Comment Delete Authority & Hybrid Leaf/Parent Semantics):** Both the comment author and the post author can delete comments, while other authenticated users receive `403 Forbidden`. Deleting a leaf comment hard-deletes it (and prunes any now-childless soft-deleted ancestors); deleting a parent comment with active replies soft-deletes it (`author_id = NULL`, `content = NULL`, `deleted_at IS NOT NULL`), clears its likes, and renders `"[Comment deleted]"` while preserving child replies and disabling likes/replies (`400 Bad Request`) on the deleted placeholder.
- [ ] **AC-4 (Comment Edit & Binary Likes):** Only the comment author can edit an active comment (`403 Forbidden` for others including the post author, `400` if deleted), setting `edited_at` and rendering a `· Edited` indicator. Authorized authenticated users can idempotently Like and Unlike active comments (`POST`/`DELETE /api/comments/[id]/like`) with accurate like counts and optimistic UI updates.
- [ ] **AC-5 (Post Visibility Inheritance, Privacy & Rate Limiting):** Comment reads, writes, and likes enforce parent post visibility (`PUBLIC` readable by unauthenticated visitors; `FRIENDS` restricted to author + accepted friends; `ONLY_ME` restricted to author; unauthorized access returns `404 Not Found`), reject cross-post `parentCommentId` (`404`), never expose private user fields (`email`), and enforce Redis rate limiting (`429` with `Retry-After`) and CSRF origin checks on mutations.
- [ ] **AC-6 (Batch Thread Hydration & Keyset Cursor Pagination):** `GET /api/posts/[id]/comments` paginates top-level comments chronologically via opaque keyset cursors (`zero OFFSET`, rejecting malformed cursors with `400`), batch-hydrates all nested replies via `root_comment_id IN (...)` plus batched authors and like counts in constant queries (zero N+1), and accurately keeps `post.counts.comments` aligned with active non-deleted comments.
- [ ] **AC-7 (Responsive UI & Automated Verification):** `/posts/[id]` renders the full 3-level nested comment UI (with `PostCard` navigation to `/posts/[id]#comments`) cleanly across Light/Dark themes and `375px` mobile + desktop viewports with zero horizontal overflow, verified by passing unit, component, live PostgreSQL+Redis integration, and Playwright E2E tests plus `atool verify P4-S1`.
