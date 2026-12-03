# Implementation Plan: P3-S2 — Posts CRUD, Visibility Enforcement, Photo Grid & Post Details

## 1. Technical Approach

### Architectural Strategy & Module Boundaries
`P3-S2` builds on the unified `apps/web` write path (`ADR-005`), reusing existing `P1-S2` schema tables (`posts`, `media_assets`, `post_likes`, `comments`), `P2-S3` Cloudinary ownership & cleanup primitives (`verifyOwnedPostAssets`, `syncPostMediaAttachments`, `deleteCloudinaryAssetsBestEffort`), `P2-S4` profile cache invalidation (`invalidateProfileCache`), and `P3-S1` friendship checks (`areAcceptedFriends`) & microsecond-safe keyset cursor codec (`encodeTimestampCursor` / `decodeTimestampCursor`).

1. **Shared Contracts (`packages/shared`):**
   - Keep `@repo/shared` root strictly browser-safe.
   - Extend `packages/shared/src/schemas/post.ts` with `createOriginalPostSchema` (enforcing `content` <= 5,000 chars and/or `1..4` unique `mediaAssetIds`, explicitly disallowing `sharedPostId` until `P3-S3`) and `profilePostsQuerySchema` (reusing cursor validation + `limit` `1..50`, default `10`). Keep existing `createPostSchema`, `editPostSchema`, and `sharePostSchema` intact for backward compatibility and `P3-S3`.
2. **Neutral Post Types & Helpers (`apps/web/src/lib/post-types.ts`):**
   - Pure TypeScript DTO interfaces (`PostAuthorDto`, `PostMediaDto`, `PostDto`, `PaginatedPostsResponse`) and pure formatting/display helpers (`POST_VISIBILITY_META`, `formatPostTimestamp`, `buildPostMetaDescription`) shared safely by both Server Components and `'use client'` components (preventing Next.js RSC client-module boundary errors).
3. **Posts Domain Service (`apps/web/src/lib/posts.ts`):**
   - **Visibility Resolver:**
     - `getAllowedPostVisibilities(db, viewerId, authorId)`: returns `['PUBLIC', 'FRIENDS', 'ONLY_ME']` for owner, `['PUBLIC', 'FRIENDS']` when `areAcceptedFriends(db, viewerId, authorId)` is true, and `['PUBLIC']` otherwise (never consulting `follows`!).
     - `canViewerSeePost(db, viewerId, post)`: single-post check reusing the exact same rule.
   - **Zero-N+1 Batched Hydration (`hydratePosts`):**
     - Given an ordered list of raw `posts` rows + optional `viewerId`, executes at most 4 parallel batched queries (using `inArray` over distinct `authorIds` and `postIds`):
       1. Authors via `PUBLIC_USER_COLUMNS` exclusively (never `email`).
       2. Attached `media_assets` ordered by `display_order ASC` (omitting `cloudinaryPublicId` from serialized DTOs).
       3. Aggregated counts for `post_likes`, `comments`, and reshares (`posts.shared_post_id IN (...)`) via `GROUP BY`.
     - Assembles `PostDto[]` preserving input order.
   - **Mutations:**
     - `createPost`: enforces `RATE_LIMIT_POLICIES.postsCreate` (`20` / `10 min`, `failureMode: 'open'`) keyed by `actorId`; normalizes empty/whitespace `content` to `null`; verifies `hasContent || mediaAssetIds.length > 0`; inside `db.transaction`, inserts into `posts` and calls `syncPostMediaAttachments` (which enforces ownership `403`, purpose `POST_IMAGE` `400`, unattached `409`, missing `404`, and `0..3` ordering); post-commit invalidates `cache:profile:<username>` if `visibility === 'PUBLIC'`.
     - `updatePost`: validates UUID (`404` if invalid/missing) and `existing.authorId === actorId` (`403` for non-authors); inside `db.transaction`, evaluates resulting content + resulting media count to preserve the non-empty invariant (`400` if original post would have neither text nor media), updates `posts` (`editedAt = now()`, `updatedAt = now()`), and calls `syncPostMediaAttachments` when `mediaAssetIds !== undefined`; post-commit invokes `deleteCloudinaryAssetsBestEffort(removedPublicIds)` and invalidates `cache:profile:<username>` whenever `existing.visibility !== updated.visibility` and either is `'PUBLIC'`.
     - `deletePost`: validates UUID (`404`) and `existing.authorId === actorId` (`403`); inside `db.transaction`, collects attached `media_assets.cloudinaryPublicId`s and deletes the `posts` row (FK cascades remove `media_assets`, `post_likes`, `comments`); post-commit invokes `deleteCloudinaryAssetsBestEffort(publicIds)` and invalidates `cache:profile:<username>` if deleted post was `'PUBLIC'`.
   - **Reads:**
     - `getPostByIdForViewer`: validates UUID (invalid → `null`), loads post, checks `canViewerSeePost` (unauthorized → `null`), hydrates and returns `PostDto`.
     - `listUserPosts`: resolves normalized `username` → user (`404` if absent), computes `allowedVisibilities`, applies microsecond-safe keyset cursor pagination on `(posts.created_at DESC, posts.id DESC)` using `to_char(posts.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` and `encodeTimestampCursor`/`decodeTimestampCursor`, fetches `limit + 1` rows to determine `nextCursor`, and batch-hydrates `PostDto[]`.
4. **Testable Route Handler Factory (`apps/web/src/lib/post-route-handlers.ts`) + Thin Route Files:**
   - Mirrors `social-route-handlers.ts` with dependency injection for unit testing without live DB/Redis:
     - `POST /api/posts`: `assertSameOrigin` → `requireApiSession` → JSON parse + `createOriginalPostSchema` → `createPost` → `201 Created` `{ post }`, `Cache-Control: no-store` (or `429` via `createRateLimitResponse`).
     - `GET /api/posts/[id]`: optional `readSessionFromHeaders` → `getPostByIdForViewer` → `404` if `null`, else `200 OK` `{ post }`, `Cache-Control: no-store`.
     - `PATCH /api/posts/[id]`: `assertSameOrigin` → `requireApiSession` → JSON parse + `editPostSchema` → `updatePost` → `200 OK` `{ post }`, `Cache-Control: no-store`.
     - `DELETE /api/posts/[id]`: `assertSameOrigin` → `requireApiSession` → `deletePost` → `200 OK` `{ deleted: true, postId }`, `Cache-Control: no-store`.
     - `GET /api/users/[username]/posts`: optional `readSessionFromHeaders` → `profilePostsQuerySchema` → `listUserPosts` → `200 OK` `{ items, nextCursor }`, `Cache-Control: no-store`.
5. **Responsive UI & Pages (`apps/web/src/components/posts/`, `apps/web/src/app/`):**
   - Uses Tailwind CSS v4 + `shadcn/ui` OKLCH tokens (`Card`, `Button`, `Dialog`, `DropdownMenu`, `Avatar`, `EmptyState`, `Skeleton`).
   - `uploadPostImageSequential` helper in `apps/web/src/lib/upload-client.ts` (client-safe): validates client-side image count/type/size (`<= 4 MB`, JPEG/PNG/WebP/GIF) and uploads files **sequentially, one file per request** to `POST /api/uploads` (`purpose: 'POST_IMAGE'`).
   - `PostPhotoGrid`: responsive 1/2/3/4 Facebook-style layouts + accessible Lightbox `Dialog` with `ArrowLeft`/`ArrowRight`/`Escape` navigation and photo counter.
   - `PostComposer`: textarea (`<= 5,000` chars with live counter), visibility selector (`Public`, `Friends`, `Only me`), multi-image picker (up to 4) with thumbnail previews, remove, and move-left/move-right reorder buttons, and publish button.
   - `EditPostDialog` & `DeletePostDialog`: accessible modal dialogs for author edit (text, visibility, existing + newly uploaded images up to 4 with remove/reorder) and permanent delete confirmation.
   - `PostCard`: safe plain-text body (`whitespace-pre-wrap break-words`), `PostPhotoGrid`, author header & timestamp link to `/posts/[id]`, visibility badge, `(edited)` indicator, engagement summary bar + Copy Link action, and author-only `DropdownMenu` (`Edit post`, `Delete post`).
   - `ProfileTimeline` integrated into `ProfileView` & `/u/[username]/page.tsx` (SSR initial page + `PostComposer` for owner + cursor `"Load more posts"`).
   - `FeedComposerPanel` integrated into `/feed/page.tsx` (replaces Phase 2 teaser card with working `PostComposer` and confirmation banner linking to the newly created `/posts/[id]`).
   - Dedicated SSR `/posts/[id]/page.tsx` + `PostDetailView` (`AppShell` when authenticated, `PublicHeader` when unauthenticated, `notFound()` + `noindex, nofollow` on invalid/missing/unauthorized posts, `noindex, nofollow` on `FRIENDS`/`ONLY_ME` posts, redirects to `/u/[username]` upon delete, comments placeholder for `P4-S1`).

---

## 2. Planned File Changes

### Create
- `apps/web/src/lib/post-types.ts` — Neutral shared TypeScript DTOs (`PostDto`, `PostMediaDto`, `PostAuthorDto`, `PaginatedPostsResponse`), visibility metadata, and pure formatting helpers safe for both Server and Client Components.
- `apps/web/src/lib/posts.ts` — Core post domain service (`canViewerSeePost`, `getAllowedPostVisibilities`, `hydratePosts`, `createPost`, `getPostByIdForViewer`, `updatePost`, `deletePost`, `listUserPosts`).
- `apps/web/src/lib/post-route-handlers.ts` — DI-friendly Next.js API route handler factories for all 5 post endpoints.
- `apps/web/src/lib/upload-client.ts` — Client-safe single-file sequential image upload helper targeting `POST /api/uploads` (`purpose: 'POST_IMAGE'`) with client pre-validation.
- `apps/web/src/app/api/posts/route.ts` — Thin `POST /api/posts` route handler (`runtime = 'nodejs'`, `dynamic = 'force-dynamic'`).
- `apps/web/src/app/api/posts/[id]/route.ts` — Thin `GET`, `PATCH`, `DELETE /api/posts/[id]` route handler.
- `apps/web/src/app/api/users/[username]/posts/route.ts` — Thin `GET /api/users/[username]/posts` cursor-paginated timeline route handler.
- `apps/web/src/components/posts/post-photo-grid.tsx` — Responsive 1-to-4 image photo grid and accessible Lightbox viewer dialog.
- `apps/web/src/components/posts/post-composer.tsx` — Interactive post composer with visibility selector, character counter, and sequential up-to-4 image uploader/reorderer.
- `apps/web/src/components/posts/edit-post-dialog.tsx` — Author edit dialog supporting text, visibility, and image add/remove/reorder.
- `apps/web/src/components/posts/delete-post-dialog.tsx` — Accessible delete confirmation dialog.
- `apps/web/src/components/posts/post-card.tsx` — Reusable post card component with author header, visibility badge, photo grid, engagement summary, copy-link, and author-only edit/delete menu.
- `apps/web/src/components/posts/profile-timeline.tsx` — Interactive profile timeline client wrapper (owner `PostComposer`, post list, cursor `"Load more posts"`, live create/edit/delete updates).
- `apps/web/src/components/posts/post-detail-view.tsx` — Client wrapper for `/posts/[id]` handling live edit updates, post-delete navigation to `/u/[username]`, and the `P4-S1` comments placeholder.
- `apps/web/src/components/posts/feed-composer-panel.tsx` — Client wrapper rendering `PostComposer` on `/feed` with success banner & direct link to the published post until `P3-S3` newsfeed arrives.
- `apps/web/src/app/posts/[id]/page.tsx` — SSR post detail page with `generateMetadata` (`noindex, nofollow` for non-public/missing), server-side visibility enforcement, and `AppShell` vs `PublicHeader` layout.
- `apps/web/src/lib/__tests__/posts.test.ts` — Unit tests for `posts.ts` visibility matrix, ownership checks, empty-post guards, Cloudinary cleanup calls, and profile cache invalidation.
- `apps/web/src/lib/__tests__/post-route-handlers.test.ts` — Node-environment unit tests for all 5 route handlers (CSRF, `401`, `403`, `404`, `409`, `429`, `200`/`201`, `Cache-Control: no-store`).
- `apps/web/src/components/posts/__tests__/post-components.test.tsx` — RTL component tests for `PostPhotoGrid` (1–4 layouts & lightbox), `PostCard` (author vs non-author menu, plain-text escaping), and `PostComposer` (validation & visibility).
- `apps/web/src/__tests__/posts.integration.test.ts` — Live PostgreSQL + Upstash Redis integration tests verifying CRUD, visibility boundaries (including follower-only isolation), foreign `media_assets` `403` rejection, image removal & post deletion DB + Cloudinary cleanup trigger, microsecond-safe cursor pagination, and `cache:profile:<username>` invalidation.
- `apps/web/e2e/posts.spec.ts` — Playwright E2E tests covering create/edit/delete, visibility enforcement across owner/friend/non-friend/unauthenticated on `/u/[username]` and `/posts/[id]`, and photo grid + lightbox across desktop and mobile viewports.

### Modify
- `packages/shared/src/schemas/post.ts` — Add `createOriginalPostSchema` and `profilePostsQuerySchema` alongside existing schemas.
- `packages/shared/src/__tests__/schemas.test.ts` (or new `packages/shared/src/__tests__/post-schemas.test.ts`) — Add unit tests for `createOriginalPostSchema`, `editPostSchema`, and `profilePostsQuerySchema`.
- `apps/web/src/components/profile/profile-view.tsx` — Replace Phase 3 placeholder `EmptyState` with `ProfileTimeline` receiving SSR initial posts & cursor.
- `apps/web/src/app/u/[username]/page.tsx` — Load initial visibility-filtered profile posts (`listUserPosts`) in SSR and pass to `ProfileView`.
- `apps/web/src/app/feed/page.tsx` — Replace Phase 2 composer teaser card with interactive `FeedComposerPanel`.

---

## 3. Data & Migration Plan
**None.** All required PostgreSQL tables (`posts`, `media_assets`, `post_likes`, `comments`, `friendships`), check constraints (`posts_content_length_check`, `media_assets_attachment_check`), partial unique index (`media_assets_post_order_uidx`), and pagination indexes (`posts_author_created_id_idx`, `posts_author_vis_created_id_idx`) were already created and verified in `P1-S2`.

---

## 4. Verification & Test Strategy

| Spec Acceptance Criterion | Automated Verification Coverage |
|---|---|
| **AC-1 (Post Creation & Limits)** | `packages/shared` schema tests + `post-route-handlers.test.ts` (`400` empty/`>5000` chars/`>4` images/duplicate IDs/`AVATAR` asset, `429` `postsCreate` rate limit, `201` happy path) + `posts.integration.test.ts` + `posts.spec.ts` E2E. |
| **AC-2 (Cross-User Media Ownership)** | `posts.test.ts` + `posts.integration.test.ts` (real DB rows owned by User B rejected with `403` on User A's `POST`/`PATCH`; asset already linked to another post rejected with `409`). |
| **AC-3 (Author-Only Edit & Delete)** | `post-route-handlers.test.ts` (`401` unauthenticated, `403` non-author) + `posts.integration.test.ts` (live DB non-author `PATCH`/`DELETE` returns `403` and leaves DB untouched). |
| **AC-4 (Strict Per-Post Visibility)** | `posts.test.ts` + `posts.integration.test.ts` (owner vs accepted friend vs one-way follower vs non-friend vs unauthenticated across `PUBLIC`/`FRIENDS`/`ONLY_ME` on single-post & timeline reads) + `posts.spec.ts` E2E verifying SSR `/u/[username]` and `/posts/[id]` (`404` + `noindex, nofollow` for unauthorized/non-public). |
| **AC-5 (Image Removal & Deletion Cleanup)** | `posts.test.ts` + `posts.integration.test.ts` (verifies `edited_at` update, `media_assets` removal, reorder without unique-index collision, post-commit `deleteCloudinaryAssetsBestEffort` invoked with exact removed/deleted `cloudinaryPublicId`s, and `cache:profile:<username>` Redis key deleted on `PUBLIC` count change). |
| **AC-6 (Photo Grid, Profile Timeline & Detail UI)** | `post-components.test.tsx` (1/2/3/4 grid rendering, lightbox keyboard nav, author-only menu, safe text rendering) + `posts.spec.ts` Playwright E2E across `desktop-chromium` (`1280px`) and `mobile-chromium` (`390px`) checking zero horizontal overflow, timeline pagination, and safe public HTML without `email`. |
| **AC-7 (Full Suite & Gate Verification)** | `atool verify P3-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm web:test:integration`, and `pnpm test:e2e`. |
