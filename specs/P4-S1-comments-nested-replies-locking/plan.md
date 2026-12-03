# Implementation Plan: P4-S1 — 3-Level Nested Comments, Likes, Soft-Delete & Subtree Reply-Locking

## 1. Technical Approach

### Architectural Design & Module Boundaries
- **Zero-Schema-Change Reuse:** The existing `comments` and `comment_likes` tables, DB `CHECK` constraints (`depth BETWEEN 1 AND 3`, hierarchy invariant, `content` length `<= 2000`, soft-delete invariant), and B-tree indexes (`comments_post_depth_created_idx`, `comments_root_created_idx`, `comments_parent_id_idx`, `comment_likes` PK) already exist from `P1-S2` (`packages/db/src/schema/comments.ts`). No SQL migrations are needed.
- **Shared Validation & Rate-Limit Policies (`packages/shared`):**
  - Keep `@repo/shared` root browser-safe: add `listCommentsQuerySchema` (`cursor` optional `1..256`, coerced `limit` `1..50` default `LIMITS.DEFAULT_PAGE_SIZE`) alongside the existing `createCommentSchema`, `editCommentSchema`, and `toggleRepliesDisabledSchema` in `packages/shared/src/schemas/comment.ts` (already re-exported via `packages/shared/src/schemas/index.ts`).
  - Add `RATE_LIMIT_POLICIES.commentLikesToggle` (`120` requests / `10 min`, `failureMode: 'open'`, scope `'comments:likes'`) next to the existing `RATE_LIMIT_POLICIES.commentsCreate` (`40` / `10 min`, `failureMode: 'open'`) in `packages/shared/src/server/rate-limiter.ts`.
- **Browser-Safe Comment DTOs & Pure Tree Helpers (`apps/web/src/lib/comment-types.ts`):**
  - Define `CommentAuthorDto`, `CommentNodeDto`, `PaginatedCommentsResponse`, `CreateCommentMutationResult`, `EditCommentMutationResult`, `ToggleRepliesDisabledMutationResult`, `DeleteCommentMutationResult` (`HARD_DELETED` | `SOFT_DELETED`), and `CommentLikeMutationResult`.
  - Provide pure client-safe tree mutation helpers (`insertCommentIntoTree`, `updateCommentInTree`, `applyRepliesDisabledToSubtree`, `applyCommentDeleteToTree`, `updateCommentLikeInTree`) so both `CommentSection` and unit tests manipulate the 3-level tree deterministically without full page reloads or React 19 effect anti-patterns.
- **Authoritative Server Service (`apps/web/src/lib/comments.ts`):**
  - **Visibility Inheritance:** Reuse `canViewerSeePost` from `@/lib/posts` so `PUBLIC` posts allow unauthenticated reads & authenticated writes, `FRIENDS` posts restrict access to author + accepted mutual friends, and `ONLY_ME` posts restrict access to author only (returning `AppError.notFound('Post not found.')` whenever unauthorized).
  - **Batch Thread Hydration (`listPostComments`):**
    1. Load post `{ id, authorId, visibility }` and authorize via `canViewerSeePost`.
    2. Fetch `limit + 1` top-level (`depth = 1`) comments ordered by `(created_at ASC, id ASC)` using microsecond-safe forward keyset cursor pagination (`encodeTimestampCursor` / `decodeTimestampCursor` + `sql` `timestamptz` tuple comparison, zero `OFFSET`).
    3. Batch-fetch all descendant replies (`root_comment_id IN (:topLevelIds)`) ordered by `(created_at ASC, id ASC)` in **1 query**.
    4. Parallel batch-fetch: authors strictly via `PUBLIC_USER_COLUMNS`, `comment_likes` aggregate counts, viewer `comment_likes`, and active post comment count (`isNull(comments.deletedAt)`).
    5. Assemble the 3-level nested tree in memory and compute `effectiveRepliesDisabled`, `isReplyLockedForViewer`, `canEdit`, `canDelete`, `canToggleRepliesDisabled`, `likesCount`, and `viewerHasLiked` per node.
  - **Create Comment & Nested Reply (`createComment`):**
    - Enforce `RATE_LIMIT_POLICIES.commentsCreate` (`AppError.rateLimited(result.retryAfterSeconds, buildRateLimitHeaders(result))`), `canViewerSeePost`, and `createCommentSchema`.
    - When `parentCommentId` is supplied: fetch target comment scoped to `postId` (`404` if missing or on another post), reject if `deletedAt !== null` (`400`), execute the **O(1) subtree lock query** (`SELECT id, author_id, replies_disabled FROM comments WHERE id IN (:targetId, :parentId, :rootId)` — 1 to 3 PK rows), and throw `AppError.forbidden('Replies are disabled for this comment thread.')` if ANY row has `repliesDisabled === true && authorId !== actorId`.
    - Compute `effectiveParentId = target.depth === 3 ? target.parentCommentId : target.id`, `effectiveRootId = target.rootCommentId ?? target.id`, and `effectiveDepth = Math.min(target.depth + 1, 3)`.
    - Insert and return hydrated `CommentNodeDto` plus updated `postCommentsCount`.
  - **Edit Comment (`editComment`) & Toggle Reply Lock (`setCommentRepliesDisabled`):**
    - Load comment + parent post, verify `canViewerSeePost` (`404`), verify `comment.authorId === actorId` (`403` — post author cannot edit or lock someone else's comment), reject if `comment.deletedAt !== null` (`400`).
    - `editComment` updates `content`, `editedAt = now()`, `updatedAt = now()`.
    - `setCommentRepliesDisabled` updates `repliesDisabled` and `updatedAt = now()` (leaving `editedAt` unchanged).
  - **Delete Comment (`deleteComment`):**
    - Load comment + parent post; authorize `comment.authorId === actorId || post.authorId === actorId` (otherwise `404` if `!canViewerSeePost`, or `403` if post is visible). Reject if `comment.deletedAt !== null` (`400`).
    - Inside `db.transaction`: lock target comment row (`FOR UPDATE`), check `SELECT id FROM comments WHERE parent_comment_id = :id LIMIT 1`.
    - **Leaf (0 children):** Hard-delete the row and walk up `parentCommentId` (at most 2 hops: L2 → L1) pruning any soft-deleted ancestor (`deletedAt !== null`) that now has zero remaining children. Return `{ mode: 'HARD_DELETED', commentId, prunedAncestorIds, postCommentsCount }`.
    - **Parent (≥ 1 child):** Soft-delete (`authorId = null, content = null, deletedAt = now(), updatedAt = now()`) and delete `comment_likes` for `commentId`. Return `{ mode: 'SOFT_DELETED', commentId, comment, postCommentsCount }`.
  - **Idempotent Comment Likes (`likeComment` / `unlikeComment`):**
    - Enforce `RATE_LIMIT_POLICIES.commentLikesToggle`, `canViewerSeePost` (`404`), reject deleted comment (`400`), execute `INSERT ... ON CONFLICT DO NOTHING` / `DELETE` on `comment_likes`, and return `{ commentId, liked, likesCount }`.
  - **Active Comment Count Alignment (`apps/web/src/lib/posts.ts`):**
    - Update the batched `comments` count query in `hydratePosts` to include `isNull(comments.deletedAt)` so soft-deleted `[Comment deleted]` placeholders do not inflate `post.counts.comments`.
- **Testable Route Handler Factory & Next.js Route Handlers (`apps/web`):**
  - Mirror `post-route-handlers.ts` by placing DI-friendly route factories in `apps/web/src/lib/comment-route-handlers.ts` using `assertSameOrigin`, `readSessionFromHeaders`, `requireApiSession`, `handleApiError`, and `Cache-Control: no-store`.
  - Wire thin Next.js App Router `route.ts` files for all 5 API routes (7 HTTP methods).
- **UI Component Architecture (`apps/web/src/components/comments/`):**
  - `CommentSection`: SSR-initializable client container rendered on `/posts/[id]#comments` with top-level composer (or sign-in CTA when unauthenticated), nested thread list, `"Load more comments"` cursor pagination, empty state, and `onCommentsCountChange` syncing back to `PostDetailView`.
  - `CommentItem`: recursive up-to-3-level comment node using Tailwind semantic tokens (`bg-card`, `bg-muted`, `border-border`, `text-foreground`, `text-muted-foreground`, `text-primary`, `text-destructive`) for automatic Light/Dark mode parity and safe `375px` mobile nesting (`pl-3 sm:pl-5 border-l-2 border-border`). Handles `"[Comment deleted]"` placeholders, optimistic Like/Unlike, inline reply composer (`Replying to @username`), inline edit form, `Disable replies` / `Enable replies` author action, lock indicators across locked comments & descendants, and `DeleteCommentDialog`.
  - `DeleteCommentDialog`: accessible `shadcn/ui` confirmation modal matching `DeletePostDialog`.
  - `PostDetailPage` + `PostDetailView` + `PostCard`: SSR-preload initial comments on `/posts/[id]`, render `<CommentSection />` in `<section id="comments" aria-label="Comments">`, and add a touch-friendly `Comment` button on `PostCard` linking to `/posts/[id]#comments` (or focusing the comment box on the detail page).

## 2. Planned File Changes

### Create
- `packages/shared/src/__tests__/comment-schemas.test.ts` — Unit tests for `createCommentSchema`, `editCommentSchema`, `toggleRepliesDisabledSchema`, and `listCommentsQuerySchema`.
- `apps/web/src/lib/comment-types.ts` — Browser-safe comment DTO interfaces and pure 3-level tree mutation/reconciliation helpers.
- `apps/web/src/lib/comments.ts` — Server-side comments domain service (batch hydration, 3-level nesting, O(1) subtree `repliesDisabled` enforcement, edit, hybrid leaf/parent delete with tombstone pruning, idempotent comment likes).
- `apps/web/src/lib/comment-route-handlers.ts` — Dependency-injected Next.js route handler factories with CSRF, auth, Zod validation, and `no-store` responses.
- `apps/web/src/app/api/posts/[id]/comments/route.ts` — `GET` and `POST` handlers for post comments & replies.
- `apps/web/src/app/api/comments/[id]/route.ts` — `PATCH` (edit) and `DELETE` (hybrid leaf/parent delete) handlers.
- `apps/web/src/app/api/comments/[id]/replies-disabled/route.ts` — `PATCH` handler for toggling `repliesDisabled`.
- `apps/web/src/app/api/comments/[id]/like/route.ts` — `POST` and `DELETE` handlers for idempotent comment likes.
- `apps/web/src/components/comments/delete-comment-dialog.tsx` — Confirmation dialog for deleting a comment.
- `apps/web/src/components/comments/comment-item.tsx` — Recursive 3-level comment item with like, reply, edit, lock toggle, lock badges, and `[Comment deleted]` placeholder.
- `apps/web/src/components/comments/comment-section.tsx` — Top-level composer, nested thread container, and cursor-paginated `"Load more comments"` UI.
- `apps/web/src/lib/__tests__/comment-types.test.ts` — Unit tests for pure 3-level tree insertion, subtree reply-lock propagation, soft-delete replacement, and leaf/tombstone removal helpers.
- `apps/web/src/lib/__tests__/comment-route-handlers.test.ts` — Unit tests for all 7 route handlers (auth, CSRF, Zod validation, 400/401/403/404/429 responses, `Cache-Control: no-store`).
- `apps/web/src/components/comments/__tests__/comment-section.test.tsx` — React Testing Library component tests covering 3-level rendering, `[Comment deleted]` placeholder preserving replies, reply-lock UI hiding/badge propagation, optimistic like, inline edit/reply, and unauthenticated read-only prompt.
- `apps/web/src/lib/__tests__/comments.integration.test.ts` — Live PostgreSQL + Redis integration tests verifying 3-level nesting & L3 attachment, O(1) subtree `repliesDisabled` bypass protection across L1/L2/L3, author exception, hybrid delete + tombstone pruning, post-author delete authority, idempotent likes, post visibility isolation, cross-post rejection, cursor pagination, and zero `email` leakage.
- `apps/web/e2e/comments.spec.ts` — Playwright E2E tests (desktop & mobile viewports) verifying end-to-end 3-level nested commenting, level-3 attachment, comment likes, editing, subtree reply-locking UI + direct API `403` bypass check, soft-delete `[Comment deleted]` preserving replies, post-author deletion, and zero mobile horizontal overflow.

### Modify
- `packages/shared/src/schemas/comment.ts` — Add and export `listCommentsQuerySchema` and `ListCommentsQueryInput`.
- `packages/shared/src/server/rate-limiter.ts` — Add `RATE_LIMIT_POLICIES.commentLikesToggle` (`120 / 10 min`, `failureMode: 'open'`).
- `apps/web/src/lib/posts.ts` — Filter `hydratePosts` batched comment count aggregate with `isNull(comments.deletedAt)` so soft-deleted placeholders are excluded from active comment counts.
- `apps/web/src/app/posts/[id]/page.tsx` — SSR-preload initial comment page via `listPostComments` and pass `initialComments` to `PostDetailView`.
- `apps/web/src/components/posts/post-detail-view.tsx` — Replace Phase 4 placeholder with `<CommentSection />` under `#comments` and sync live `post.counts.comments`.
- `apps/web/src/components/posts/post-card.tsx` — Link comment count to `/posts/[id]#comments` and add a touch-friendly `Comment` action button in the card footer (4-column action bar with responsive labels so `375px` mobile stays overflow-free).

## 3. Data & Migration Plan
- **Migrations:** None required. `comments` and `comment_likes` (plus all required `CHECK` constraints and indexes: `comments_post_depth_created_idx`, `comments_root_created_idx`, `comments_parent_id_idx`, `comments_author_id_idx`) were created and verified in `P1-S2`.
- **Query Budget:** `listPostComments` executes at most 7 queries regardless of thread depth/reply count (post lookup, optional friendship check, top-level page, batched replies by `root_comment_id`, batched authors via `PUBLIC_USER_COLUMNS`, batched like counts, batched viewer likes, active count). Subtree reply-lock enforcement inspects 1–3 rows by primary key (`IN (...)`).

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Coverage |
|---|---|
| **AC-1 (3-Level Nesting & L3 Attachment)** | `comment-schemas.test.ts` (1..2,000 char validation), `comment-types.test.ts` (tree insertion at L1/L2/L3), `comments.integration.test.ts` (L1→L2→L3 creation + reply to L3 attaching under L2 at depth 3), `comments.spec.ts` (E2E nested reply flow). |
| **AC-2 (Subtree `repliesDisabled` — UI + Backend)** | `comment-types.test.ts` (subtree lock propagation), `comment-route-handlers.test.ts` (`403` non-author toggle / locked reply), `comments.integration.test.ts` (direct service/API bypass attempts against locked L1, L2 child, and L3 grandchild return `403`; locking author can still reply & re-enable), `comment-section.test.tsx` (UI hides Reply & shows lock badge), `comments.spec.ts` (UI + raw `page.request.post` `403` bypass verification). |
| **AC-3 (Delete Authority & Hybrid Leaf/Parent Semantics)** | `comment-route-handlers.test.ts` (`403` unauthorized, `400` already deleted), `comments.integration.test.ts` (comment author & post author allowed; bystander `403`; leaf hard-delete; parent soft-delete preserving replies & clearing likes; pruning orphaned soft-deleted ancestor when last child deleted; `400` on liking/replying to deleted placeholder), `comment-section.test.tsx` (`[Comment deleted]` UI rendering), `comments.spec.ts` (E2E soft-delete & post-author delete). |
| **AC-4 (Comment Edit & Binary Likes)** | `comment-route-handlers.test.ts` (edit/like contracts), `comments.integration.test.ts` (author-only edit setting `editedAt`; post author gets `403` on edit; idempotent like/unlike counts), `comment-section.test.tsx` (optimistic like + inline edit + `· Edited`), `comments.spec.ts` (E2E edit & like persistence). |
| **AC-5 (Visibility Inheritance, Privacy & Rate Limiting)** | `comment-route-handlers.test.ts` (`401`, CSRF `403`, `429` with `Retry-After`, `Cache-Control: no-store`), `comments.integration.test.ts` (`PUBLIC` unauth read, `FRIENDS` friend-only vs follower/stranger `404`, `ONLY_ME` owner-only `404`, cross-post `parentCommentId` `404`, zero `email` in DTOs, Redis rate limiting `commentsCreate` & `commentLikesToggle`). |
| **AC-6 (Batch Hydration, Cursor Pagination & Active Counts)** | `comments.integration.test.ts` (chronological keyset cursor pagination with zero duplicates/skips across pages, malformed cursor `400`, batched thread hydration, active `post.counts.comments` excluding soft-deleted rows). |
| **AC-7 (Responsive UI & Full Verification Gates)** | `comments.spec.ts` (desktop `1280×800` & mobile `375×812` with zero horizontal overflow & Dark Mode checks), `atool verify P4-S1 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm web:test:integration`, and `pnpm test:e2e`. |
