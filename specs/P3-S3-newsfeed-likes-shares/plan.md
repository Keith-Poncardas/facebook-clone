# Implementation Plan: P3-S3 — Cursor-Paginated Newsfeed, Post Likes & In-App Repost/Quote-Share

## 1. Technical Approach

### Architectural Strategy & Module Boundaries
- **Zero Schema Migration Required:** All tables, constraints, and indexes (`posts.is_share`, `posts.shared_post_id`, `post_likes`, `friendships`, `follows`, and composite `(author_id, created_at DESC, id DESC)` / `(shared_post_id)` indexes) are already implemented and verified in `packages/db`.
- **Browser-Safe Shared Contracts (`packages/shared`):**
  - Keep `@repo/shared` root browser-safe: add `feedQuerySchema` (`cursor?`, `limit` `1..50`, default `LIMITS.DEFAULT_PAGE_SIZE = 20`) and `sharePostBodySchema` (strict body: `content?` `<= 5,000` chars or `null`, `visibility` default `'PUBLIC'`) in `packages/shared/src/schemas/post.ts`.
  - Add `RATE_LIMIT_POLICIES.postLikesToggle` (`120` / `10 min`, `failureMode: 'open'`, scope `'posts:likes'`) in `packages/shared/src/server/rate-limiter.ts`. Reuse `RATE_LIMIT_POLICIES.postsCreate` (`20` / `10 min`, `failureMode: 'open'`) for in-app repost/quote-share creation.
- **Neutral RSC-Safe Post DTOs (`apps/web/src/lib/post-types.ts`):**
  - Add `SharedPostPreviewDto`, `SharedPostState` (`{ status: 'AVAILABLE'; post: SharedPostPreviewDto } | { status: 'UNAVAILABLE' }`), `PostLikeMutationResult`, and `SharePostMutationResult`.
  - Extend `PostDto` with `viewerHasLiked: boolean` and `sharedPost: SharedPostState | null`.
  - Keep all pure formatting/meta helpers in `post-types.ts` (never in `'use client'` modules) and update `buildPostMetaDescription` to handle share posts cleanly.
- **Posts, Newsfeed, Likes & Shares Domain Service (`apps/web/src/lib/posts.ts`):**
  - **Constant-Query Batched Hydration (`hydratePosts`):**
    1. Identify referenced `sharedPostIds` from rows where `row.isShare && row.sharedPostId`. If non-empty, fetch referenced rows from `posts` in 1 query and filter strictly to `visibility === 'PUBLIC'` (any missing or non-public original resolves to `{ status: 'UNAVAILABLE' }` with `sharedPostId: null` on the serialized DTO so zero private fields or IDs leak).
    2. Merge distinct `authorId`s (top-level posts + available `PUBLIC` shared posts) and fetch once via `PUBLIC_USER_COLUMNS`.
    3. Merge all post IDs (top-level + available `PUBLIC` shared posts) and fetch attached `media_assets` once ordered by `display_order ASC` (omitting `cloudinaryPublicId`).
    4. Run parallel aggregate counts (`post_likes`, `comments`, `posts.shared_post_id`) and (when `viewerId` is present) a single batched `post_likes` lookup `WHERE user_id = :viewerId AND post_id IN (:topLevelIds)` to compute `viewerHasLiked`.
    - Total query count is strictly bounded ($O(1)$, at most 7 queries regardless of page size — zero N+1 queries).
  - **Newsfeed Composition (`listNewsfeedPosts`):**
    - Fetch `friendIds = getAcceptedFriendIds(db, viewerId)` and `followingIds = getFollowingIds(db, viewerId)` in parallel from `apps/web/src/lib/social-relationships.ts`.
    - Compute `followedNonFriendIds` by subtracting `viewerId` and `friendIds` from `followingIds` so dual friend+follow authors are matched cleanly once.
    - Query `posts` with an `OR` predicate covering:
      - `posts.authorId = viewerId` (all visibilities),
      - (when `friendIds.length > 0`) `posts.authorId IN (friendIds) AND posts.visibility IN ('PUBLIC', 'FRIENDS')`,
      - (when `followedNonFriendIds.length > 0`) `posts.authorId IN (followedNonFriendIds) AND posts.visibility = 'PUBLIC'`.
    - Apply microsecond-safe keyset cursor filter (`to_char(posts.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` + `encodeTimestampCursor`/`decodeTimestampCursor`), `ORDER BY created_at DESC, id DESC`, `LIMIT (limit + 1)`, and batch-hydrate via `hydratePosts`.
  - **Idempotent Likes (`likePost`, `unlikePost`):**
    - Check `RATE_LIMIT_POLICIES.postLikesToggle`, validate `postId` UUID, fetch target post and enforce `canViewerSeePost` (returns `404 Not Found` if invalid/missing/unauthorized).
    - `likePost`: `INSERT INTO post_likes (post_id, user_id) VALUES (...) ON CONFLICT (post_id, user_id) DO NOTHING`.
    - `unlikePost`: `DELETE FROM post_likes WHERE post_id = :postId AND user_id = :actorId`.
    - Query live `count()` from `post_likes` for `postId` and return `{ postId, liked, likesCount }`.
  - **In-App Repost / Quote-Share (`sharePost`):**
    - Check `RATE_LIMIT_POLICIES.postsCreate`, validate `targetPostId` UUID (`404` if invalid/missing).
    - **1-Level Chain Resolution & Strict `PUBLIC` Enforcement:**
      - Load target row (`404` if not found).
      - If `target.isShare`: first check `canViewerSeePost(db, actorId, target)` (`404` if viewer cannot see the share wrapper). If `target.sharedPostId === null`, throw `404 Not Found` (`"Original post is no longer available to share."`). Load underlying original post (`404` if missing).
      - Verify `resolvedOriginal.visibility === 'PUBLIC'`; if not, throw **`AppError.forbidden('Only public posts can be shared.')` (`HTTP 403`)**.
    - Normalize optional `content` (`<= 5,000` chars or `null`), default `visibility` to `'PUBLIC'`.
    - Insert new row into `posts` with `isShare: true`, `sharedPostId: resolvedOriginal.id`.
    - Post-commit: if `visibility === 'PUBLIC'`, invalidate Redis `cache:profile:<actorUsername>`.
    - Hydrate the new share post via `hydratePosts` and compute live `originalSharesCount` for `resolvedOriginal.id`.
  - **Share Post Edit Constraint (`updatePost`):**
    - When `existing.isShare === true` and `input.mediaAssetIds` is provided with `length > 0`, reject with `400 Bad Request` (`"Shared posts cannot have attached images."`). Keep allowing empty/cleared `content` (`null`) and `visibility` updates.
- **Route Handler Factories & Thin App Router Endpoints:**
  - Extend `apps/web/src/lib/post-route-handlers.ts` with dependency-injectable factories:
    - `createGetFeedRouteHandler` (`GET /api/feed`)
    - `createLikePostRouteHandler` (`POST /api/posts/[id]/like`)
    - `createUnlikePostRouteHandler` (`DELETE /api/posts/[id]/like`)
    - `createSharePostRouteHandler` (`POST /api/posts/[id]/share`)
  - Every handler enforces `Cache-Control: no-store`, sanitized `handleApiError`, `requireApiSession`, and `assertSameOrigin` on all mutating routes.
- **Responsive UI Components & Pages (`apps/web`):**
  - Style strictly with existing Tailwind CSS v4 + `shadcn/ui` OKLCH Light/Dark tokens (`bg-card`, `bg-secondary`, `text-foreground`, `text-muted-foreground`, `border-border`, `text-primary`, `text-destructive`).
  - Keep React 19 lint clean (`react-hooks/set-state-in-effect`): mount inner form inside `SharePostDialog` only when `open` is `true` with a `key`, avoiding synchronous `setState` inside `useEffect`.
  - **`SharedPostEmbed`:** Bordered inset card inside `PostCard` for `AVAILABLE` shares (original author avatar/name/username, linked timestamp, text, `PostPhotoGrid`) and muted `"Post unavailable"` placeholder for `UNAVAILABLE` shares.
  - **`SharePostDialog`:** Radix `Dialog` modal with visibility selector, optional commentary textarea (`5,000` char counter), compact preview of the original `PUBLIC` post, submit/error handling, and `onShared` callback.
  - **`PostCard`:**
    - Interactive optimistic **Like / Unlike** button (`aria-pressed`, active primary highlight, double-click in-flight lock, automatic rollback + inline `role="alert"` error on failure).
    - Interactive **Share** button opening `SharePostDialog` when authenticated and the target (or underlying original) is `PUBLIC` and available; disabled/informative state for non-public posts or unavailable shares; unauthenticated visitors get a clean sign-in link on Like/Share while **Copy link** works for everyone (with clipboard fallback + `"Copied"` state).
    - Propagate `isAuthenticated`, `onShared` across `NewsfeedView`, `ProfileTimeline`, and `PostDetailView`.
  - **`NewsfeedView` & `/feed`:**
    - `apps/web/src/app/feed/page.tsx` loads initial page via `listNewsfeedPosts({ db: getDb() }, active.user.id, { limit: LIMITS.DEFAULT_PAGE_SIZE })` and renders `<NewsfeedView />`.
    - `NewsfeedView` composes `PostComposer` + live post list + IntersectionObserver sentinel + `"Load more posts"` button fallback + empty-state CTA (linking to `/friends`).
    - Creating a post or resharing a post prepends the new item live and increments the original post's `counts.shares` in-place; deleting a post removes it and immediately flips any matching in-view reshare cards to `{ status: 'UNAVAILABLE' }`; editing a post's visibility from `PUBLIC` to non-public immediately flips any matching in-view reshare cards to `{ status: 'UNAVAILABLE' }`.

## 2. Planned File Changes

### Create
- `apps/web/src/app/api/feed/route.ts` — Thin `GET /api/feed` App Router handler delegating to `createGetFeedRouteHandler`.
- `apps/web/src/app/api/posts/[id]/like/route.ts` — Thin `POST` & `DELETE /api/posts/[id]/like` App Router handlers delegating to `createLikePostRouteHandler` / `createUnlikePostRouteHandler`.
- `apps/web/src/app/api/posts/[id]/share/route.ts` — Thin `POST /api/posts/[id]/share` App Router handler delegating to `createSharePostRouteHandler`.
- `apps/web/src/components/posts/shared-post-embed.tsx` — Embedded original post card (`AVAILABLE`) and graceful `"Post unavailable"` card (`UNAVAILABLE`).
- `apps/web/src/components/posts/share-post-dialog.tsx` — Repost / Quote-Share modal dialog (`POST /api/posts/[id]/share`).
- `apps/web/src/components/posts/newsfeed-view.tsx` — Interactive SSR-seeded newsfeed with `PostComposer`, live prepend/update/delete/share sync, IntersectionObserver infinite scroll, and `"Load more posts"` fallback.
- `apps/web/src/__tests__/newsfeed-likes-shares-routes.test.ts` — Unit tests for `GET /api/feed`, `POST`/`DELETE /api/posts/[id]/like`, and `POST /api/posts/[id]/share` route handlers (auth, CSRF, Zod validation, `403`/`404`/`429`, `Cache-Control: no-store`).
- `apps/web/src/__tests__/newsfeed-likes-shares.integration.test.ts` — Live PostgreSQL + Redis integration tests verifying feed composition/visibility isolation, dual friend+follow deduplication, microsecond cursor pagination across pages, idempotent likes, zero-N+1 hydration query counts, `PUBLIC`-only reshare (`403` on non-public), 1-level reshare resolution, and `"Post unavailable"` on original delete or visibility downgrade.
- `apps/web/src/components/posts/__tests__/newsfeed-likes-shares-ui.test.tsx` — Vitest + Testing Library component tests for optimistic Like/Unlike + rollback, `SharePostDialog`, `SharedPostEmbed` (`AVAILABLE` & `"Post unavailable"`), Copy Link feedback, and `NewsfeedView` load-more/prepend.
- `apps/web/e2e/newsfeed-likes-shares.spec.ts` — Playwright E2E tests (desktop + mobile) covering multi-user newsfeed visibility rules (own + friend `FRIENDS`/`PUBLIC` + followed `PUBLIC` only), Like/Unlike persistence across reload, Quote-Share + Copy Link, and `"Post unavailable"` after original visibility change and deletion.

### Modify
- `packages/shared/src/schemas/post.ts` — Add `feedQuerySchema` and `sharePostBodySchema`.
- `packages/shared/src/server/rate-limiter.ts` — Add `RATE_LIMIT_POLICIES.postLikesToggle`.
- `packages/shared/src/__tests__/post-schemas.test.ts` — Add unit tests for `feedQuerySchema` and `sharePostBodySchema`.
- `apps/web/src/lib/post-types.ts` — Add `SharedPostPreviewDto`, `SharedPostState`, `PostLikeMutationResult`, `SharePostMutationResult`; extend `PostDto` with `viewerHasLiked` and `sharedPost`; update `buildPostMetaDescription`.
- `apps/web/src/lib/posts.ts` — Extend `hydratePosts` (batched `viewerHasLiked` + `sharedPost` resolution), reject images on share edits in `updatePost`, and add `listNewsfeedPosts`, `likePost`, `unlikePost`, `sharePost`.
- `apps/web/src/lib/post-route-handlers.ts` — Add `createGetFeedRouteHandler`, `createLikePostRouteHandler`, `createUnlikePostRouteHandler`, and `createSharePostRouteHandler`.
- `apps/web/src/components/posts/post-card.tsx` — Wire optimistic Like/Unlike toggle, `SharedPostEmbed`, `SharePostDialog` trigger, Copy Link fallback/feedback, and `isAuthenticated` / `onShared` props.
- `apps/web/src/components/posts/edit-post-dialog.tsx` — Hide image attachment controls when `post.isShare === true` (edit commentary + visibility only).
- `apps/web/src/components/posts/profile-timeline.tsx` — Pass `isAuthenticated` and handle `onShared` (updating original share count and prepending when on own profile) + cascade `"Post unavailable"` on in-view delete/visibility change.
- `apps/web/src/components/profile/profile-view.tsx` — Pass `isAuthenticated` to `ProfileTimeline`.
- `apps/web/src/components/posts/post-detail-view.tsx` — Pass `isAuthenticated` to `PostCard` and update `counts.shares` on `onShared`.
- `apps/web/src/app/posts/[id]/page.tsx` — Pass `isAuthenticated={Boolean(session)}` to `PostDetailView`.
- `apps/web/src/app/feed/page.tsx` — SSR-load initial newsfeed page via `listNewsfeedPosts` and render `NewsfeedView` instead of placeholder `EmptyState`.
- `apps/web/src/__tests__/post-route-handlers.test.ts` & `apps/web/src/components/posts/__tests__/post-components.test.tsx` — Update `PostDto` test fixtures for `viewerHasLiked` and `sharedPost` (and verify no regressions).

### Delete (Cleanup)
- `apps/web/src/components/posts/feed-composer-panel.tsx` — Superseded by `NewsfeedView` (verify zero remaining references before removal).

## 3. Data & Migration Plan
- **None.** All required tables (`posts`, `post_likes`, `friendships`, `follows`, `media_assets`), constraints (`posts_share_flag_check`, `posts_no_self_share_check`), and indexes (`posts_author_created_id_idx`, `posts_author_vis_created_id_idx`, `posts_shared_post_id_idx`, `post_likes_user_created_idx`) are already in `packages/db`.

## 4. Verification & Test Strategy

| Acceptance Criterion | Automated Verification Coverage |
|---|---|
| **AC-1 (Newsfeed Composition & Visibility Isolation)** | `newsfeed-likes-shares.integration.test.ts` (multi-user DB setup: own `PUBLIC`/`FRIENDS`/`ONLY_ME`, friend `PUBLIC`/`FRIENDS`/`ONLY_ME`, followed non-friend `PUBLIC`/`FRIENDS`/`ONLY_ME`, dual friend+followed user dedup, pending friend, stranger) + `newsfeed-likes-shares.spec.ts` E2E |
| **AC-2 (Cursor Pagination Integrity)** | `post-schemas.test.ts` (`feedQuerySchema`), `newsfeed-likes-shares-routes.test.ts` (invalid cursor `400`, limit bounds), `newsfeed-likes-shares.integration.test.ts` (multi-page pagination with identical-second timestamps, zero dupes/skips, `nextCursor: null` on final page) |
| **AC-3 (Idempotent Post Likes & Zero N+1 Hydration)** | `newsfeed-likes-shares-routes.test.ts` (CSRF, auth, `404`, `429`), `newsfeed-likes-shares.integration.test.ts` (repeated `likePost`/`unlikePost` idempotency, accurate counts, `404` on unauthorized `FRIENDS`/`ONLY_ME` post, constant batched query count verification in `hydratePosts`) |
| **AC-4 (Optimistic Like UX)** | `newsfeed-likes-shares-ui.test.tsx` (instant optimistic toggle + `aria-pressed` + rollback & `role="alert"` error on rejected fetch) + `newsfeed-likes-shares.spec.ts` E2E (reload persistence) |
| **AC-5 (In-App Repost / Quote-Share Authorization)** | `post-schemas.test.ts` (`sharePostBodySchema`), `newsfeed-likes-shares-routes.test.ts`, `newsfeed-likes-shares.integration.test.ts` (repost & quote-share `PUBLIC` post -> `201`, non-public `FRIENDS`/`ONLY_ME` -> `403`, 1-level reshare chain resolution, share edit commentary-only / rejects images), `newsfeed-likes-shares-ui.test.tsx` (`SharePostDialog`), `newsfeed-likes-shares.spec.ts` E2E |
| **AC-6 (`"Post unavailable"` Fallback & Privacy)** | `newsfeed-likes-shares.integration.test.ts` (deleting original post AND changing original visibility `PUBLIC` -> `FRIENDS`/`ONLY_ME` both yield `sharedPost: { status: 'UNAVAILABLE' }`, `sharedPostId: null`, zero leaked original metadata; restoring `PUBLIC` restores card) + `newsfeed-likes-shares-ui.test.tsx` (`SharedPostEmbed`) + `newsfeed-likes-shares.spec.ts` E2E |
| **AC-7 (Copy Link, Feed Live Updates & Responsive UI)** | `newsfeed-likes-shares-ui.test.tsx` (Copy Link `"Copied"` state, `NewsfeedView` live prepend & load-more) + `newsfeed-likes-shares.spec.ts` E2E across `desktop-chromium` and `mobile-chromium` + `atool verify P3-S3 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) + `pnpm web:test:integration` + `pnpm test:e2e` |
