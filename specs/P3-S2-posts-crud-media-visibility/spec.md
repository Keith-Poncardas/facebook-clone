---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T05:46:32Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P3-S2 — Posts CRUD, Visibility Enforcement, Photo Grid & Post Details

## 1. Traceability
- **Roadmap Phase:** `PHASE-3` (*Social Graph, Posts, Newsfeed & Discovery*)
- **Specification ID:** `P3-S2` (`posts-crud-media-visibility`)
- **Depends On:** `P3-S1` (`IMPLEMENTED`), `P2-S3` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 3 (Unauthenticated Visitor vs Authenticated Registered User visibility boundaries)
  - `docs/context/project-context.md` Section 4.2 (Per-Post Visibility `PUBLIC`/`FRIENDS`/`ONLY_ME`, Post Actions & Domain Limits, Edit/Delete ownership & Cloudinary cleanup, `/posts/[id]` detail page)
  - `docs/context/project-context.md` Section 4.4 (User Profiles — visibility-filtered timeline on `/u/[username]`, zero private-field leakage)
  - `docs/context/project-context.md` Section 4.10 (Image Uploads — up to 4 post images via single-file `POST /api/uploads`, `media_assets` ownership verification, post-commit best-effort Cloudinary deletion)
  - `docs/context/project-context.md` Section 4.12 (Interim `noindex, nofollow` on non-public `/posts/[id]`)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (CSRF, session guards, `postsCreate` Redis rate limit, cursor-based pagination, zero N+1 queries, XSS-safe UGC rendering)
  - `docs/database/architecture.md` Section 2.2 (`posts`, `media_assets`, `post_likes`), Section 2.7 (`cache:profile:<username>`, `rl:posts:create:*`), Section 4.1 (DB constraints), Section 5.1 (post & media indexes)
  - `.agentic/memory/decisions.md` `ADR-003`, `ADR-005`, `ADR-006`, `ADR-007`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P3-S2`)

## 2. Objective & Scope

### Objective
Deliver server-validated post creation, editing, and deletion backed by `posts` and `media_assets` (up to 4 Cloudinary images with ownership enforcement and best-effort CDN cleanup), strict per-post visibility authorization (`PUBLIC`, `FRIENDS`, `ONLY_ME`), a responsive Facebook-style 1-to-4 image photo grid with lightbox viewer, live profile timeline integration on `/u/[username]`, and the dedicated `/posts/[id]` post detail page.

### In Scope
- **Shared Validation Contracts (`packages/shared`):**
  - Reuse existing `createPostSchema`, `editPostSchema`, and `postVisibilitySchema` in `packages/shared/src/schemas/post.ts`, adding a dedicated `profilePostsQuerySchema` (optional `cursor`, bounded `limit` `1..50`, default `10`) and refining original-post create validation so `POST /api/posts` rejects non-empty `sharedPostId` until `P3-S3` introduces repost/quote-share (or validates original post payload cleanly via `createOriginalPostSchema`).
  - Export shared post DTO/visibility helpers or constants as needed while keeping `@repo/shared` root strictly browser-safe.
- **Posts Domain Service (`apps/web/src/lib/posts.ts`):**
  - Centralized visibility authorization helper `canViewerSeePost(db, viewerId, post)` and profile allowed-visibilities resolver `getAllowedPostVisibilities(db, viewerId, authorId)`:
    - Owner (`viewerId === authorId`): `['PUBLIC', 'FRIENDS', 'ONLY_ME']`.
    - Accepted friend (`areAcceptedFriends(db, viewerId, authorId)` from `apps/web/src/lib/social-relationships.ts`): `['PUBLIC', 'FRIENDS']`.
    - Unauthenticated visitor or non-friend (including one-way followers who are **not** accepted friends): `['PUBLIC']` only.
  - Batched post hydration (`hydratePosts`) fetching in constant query count (zero N+1):
    - Safe author summary strictly via `PUBLIC_USER_COLUMNS` (never `email` or account fields).
    - Attached `media_assets` ordered by `display_order ASC`.
    - Aggregated `likesCount`, `commentsCount`, and `sharesCount`.
  - `createPost(deps, actorId, input)`:
    - Enforces `RATE_LIMIT_POLICIES.postsCreate` (`20` / `10 min`, `failureMode: 'open'`, keyed by `actorId`).
    - Validates content (`<= 5,000` chars, trimmed; normalized to `null` when blank) and `mediaAssetIds` (`0..4` unique UUIDs); requires non-empty content OR at least 1 image (`400 Bad Request`).
    - Inside a single DB transaction: inserts the `posts` row (`isShare: false`, `sharedPostId: null`, default visibility `'PUBLIC'`) and attaches owned `POST_IMAGE` assets via `syncPostMediaAttachments` (rejecting foreign assets with `403`, wrong purpose `AVATAR` with `400`, missing assets with `404`, already-attached assets with `409`).
    - Post-commit: if `visibility === 'PUBLIC'`, invalidates Redis `cache:profile:<authorUsername>` so `counts.publicPosts` updates promptly.
  - `getPostByIdForViewer(deps, postId, viewerId)`:
    - Validates `postId` UUID (invalid UUID returns `null` / `404`).
    - Fetches the post and checks `canViewerSeePost`; returns `null` if missing or unauthorized so callers receive `404 Not Found` (preventing private-post existence oracle leaks).
    - Hydrates full post details (`author`, ordered `media`, `counts`, `isAuthor`, timestamps).
  - `updatePost(deps, actorId, postId, input)`:
    - Verifies post exists (`404`) and `post.authorId === actorId` (`403 Forbidden` for any non-author).
    - Inside a transaction: verifies the resulting post still satisfies the non-empty invariant (`hasContent || hasMedia || existing.isShare`, otherwise `400 Bad Request`), updates `content`, `visibility`, `editedAt = now()`, `updatedAt = now()`, and if `mediaAssetIds !== undefined`, reconciles attachments atomically via `syncPostMediaAttachments` (deleting removed `media_assets` rows and returning their `cloudinaryPublicId`s).
    - Post-commit: invokes `deleteCloudinaryAssetsBestEffort(removedPublicIds)` for any removed images (non-blocking, structured warning log on transient CDN failure), and invalidates Redis `cache:profile:<authorUsername>` if visibility changed into or out of `'PUBLIC'`.
  - `deletePost(deps, actorId, postId)`:
    - Verifies post exists (`404`) and `post.authorId === actorId` (`403 Forbidden` for any non-author).
    - Inside a transaction: collects all `cloudinaryPublicId`s attached to the post from `media_assets`, then deletes the `posts` row (FK `ON DELETE CASCADE` removes `media_assets`, `post_likes`, `comments`; `ON DELETE SET NULL` nulls `shared_post_id` on any future reshares).
    - Post-commit: invokes `deleteCloudinaryAssetsBestEffort(publicIds)` and invalidates Redis `cache:profile:<authorUsername>` if the deleted post had `visibility === 'PUBLIC'`.
  - `listUserPosts(deps, targetUsername, viewerId, options)`:
    - Looks up target user by normalized username (`404` if not found).
    - Resolves allowed visibilities (`PUBLIC` / `FRIENDS` / `ONLY_ME`) via `getAllowedPostVisibilities`.
    - Keyset cursor pagination ordered by `(posts.created_at DESC, posts.id DESC)` using microsecond-safe `to_char(posts.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` and `encodeTimestampCursor` / `decodeTimestampCursor` (zero duplicate or skipped rows across pages).
    - Hydrates all returned posts in batched queries (zero N+1).
- **Authoritative Next.js API Routes (`apps/web/src/app/api/`):**
  - `POST /api/posts` — CSRF `assertSameOrigin`, `requireApiSession`, `postsCreate` rate limit, Zod validation, returns `201 Created` with `{ post }`.
  - `GET /api/posts/[id]` — Optional session (`readSessionFromHeaders`), returns `200 OK` `{ post }` if visible, `404 Not Found` if invalid/missing/unauthorized.
  - `PATCH /api/posts/[id]` — CSRF `assertSameOrigin`, `requireApiSession`, author-only (`403`), Zod validation, returns `200 OK` `{ post }`.
  - `DELETE /api/posts/[id]` — CSRF `assertSameOrigin`, `requireApiSession`, author-only (`403`), returns `200 OK` `{ deleted: true, postId }`.
  - `GET /api/users/[username]/posts` — Optional session (`readSessionFromHeaders`), query `cursor` & `limit`, returns `200 OK` `{ items, nextCursor }` filtered strictly by viewer's allowed visibilities.
  - All routes return sanitized `AppError` JSON responses via `handleApiError` and set `Cache-Control: no-store`.
- **Responsive UI Components & Pages (`apps/web`):**
  - **`PostComposer` (`apps/web/src/components/posts/post-composer.tsx`):**
    - Author textarea (up to `5,000` chars with remaining/used counter), visibility selector (`PUBLIC` / `FRIENDS` / `ONLY_ME`), multi-image picker uploading up to 4 images **sequentially, one file per request** via `POST /api/uploads` (`purpose: 'POST_IMAGE'`), per-image preview thumbnails with remove and move-left/move-right reorder controls, inline validation/upload errors, and publish button.
    - Integrated at the top of the owner's own `/u/[username]` profile timeline AND replaces the Phase 2 composer teaser card on `/feed` (displaying a confirmation banner with a direct link to the newly published `/posts/[id]` until full newsfeed arrives in `P3-S3`).
  - **`PostPhotoGrid` (`apps/web/src/components/posts/post-photo-grid.tsx`):**
    - Responsive Facebook-style 1-, 2-, 3-, and 4-image grid layouts without horizontal overflow on mobile or desktop.
    - Click-to-expand accessible Lightbox `Dialog` with image counter (`1 / 4`), Previous/Next controls, and keyboard navigation (`ArrowLeft`, `ArrowRight`, `Escape`).
  - **`PostCard` (`apps/web/src/components/posts/post-card.tsx`):**
    - Displays author avatar, display name, `@username` link (`/u/[username]`), timestamp link (`/posts/[id]`), visibility badge (`Public` / `Friends` / `Only me`), `(edited)` indicator when edited, plain-text post body (`whitespace-pre-wrap break-words`, React-escaped), `PostPhotoGrid`, engagement count summary (`likes`, `comments`, `shares`), Copy Link button, and author-only overflow menu (`Edit post`, `Delete post`).
  - **`EditPostDialog` & `DeletePostDialog`:**
    - Accessible `Dialog` workflows allowing the author to edit text, change visibility, add/remove/reorder images (up to 4 total, sequential single-file upload via `POST /api/uploads`), or confirm permanent post deletion.
  - **Profile Timeline Integration (`apps/web/src/components/posts/profile-timeline.tsx`, `profile-view.tsx`, `apps/web/src/app/u/[username]/page.tsx`):**
    - Replaces the Phase 3 placeholder `EmptyState` on `/u/[username]` with SSR-hydrated initial visible posts, `PostComposer` for the profile owner, cursor-paginated `"Load more posts"` button, and live client state updates on create/edit/delete.
  - **Dedicated Post Detail Page (`apps/web/src/app/posts/[id]/page.tsx`):**
    - SSR page supporting both authenticated users (`AppShell`) and unauthenticated visitors (`PublicHeader`), enforcing server-side visibility (`notFound()` on invalid/missing/unauthorized posts).
    - Interim `generateMetadata`: sets page title and truncated description for `PUBLIC` posts; explicitly emits `robots: { index: false, follow: false }` for non-public (`FRIENDS` / `ONLY_ME`) or missing/inaccessible posts.
    - Displays the full `PostCard`, redirects to `/u/[username]` upon deleting the post from its detail page, and renders a clean placeholder section noting nested comments arrive in `P4-S1`.
- **Automated Tests:**
  - Unit tests (`packages/shared` + `apps/web` Vitest): post schemas, visibility matrix (`PUBLIC`/`FRIENDS`/`ONLY_ME` across owner/friend/follower/non-friend/unauthenticated), post service ownership/media-attachment/Cloudinary-cleanup behavior, API route handlers (CSRF, `401`, `403`, `404`, `409`, `429`, `200`/`201`), and UI component tests (`PostPhotoGrid` 1–4 layouts, `PostCard` author vs non-author menu, `PostComposer` validation).
  - Live PostgreSQL + Redis integration tests (`apps/web/src/__tests__/posts.integration.test.ts`): full CRUD, strict visibility isolation (proving a one-way follower cannot view `FRIENDS` posts), foreign `media_assets` `403` rejection, image removal & post deletion DB + Cloudinary cleanup trigger verification, cursor pagination without duplicates/skips, and `cache:profile:<username>` invalidation.
  - Playwright E2E tests (`apps/web/e2e/posts.spec.ts`): create/edit/delete post with visibility transitions (`PUBLIC` → `FRIENDS` → `ONLY_ME`), photo grid rendering (mocked/stubbed or real upload), profile timeline visibility across owner/friend/non-friend/anonymous visitors, and `/posts/[id]` access enforcement across desktop and mobile viewports.

### Out of Scope
- Cursor-paginated `/feed` multi-author newsfeed aggregation (`P3-S3`).
- Post Like/Unlike toggle API and optimistic UI (`P3-S3`).
- In-app Repost / Quote-Share creation (`is_share = true`, `shared_post_id`) and `"Post unavailable"` embedded share card rendering (`P3-S3`).
- User & public post search (`pg_trgm`) and Discover People (`P3-S4`).
- 3-level nested comments, comment likes, and subtree reply-locking (`P4-S1`).
- Real-time notifications (`P5-S3`).
- Full Open Graph cards, canonical URLs, dynamic `robots.txt`, and `sitemap.xml` (`P6-S1`).

## 3. Functional Requirements
1. **Post Creation (`POST /api/posts`):**
   - Authenticated users can publish an original post containing text (`1..5,000` trimmed characters) and/or `1..4` owned `POST_IMAGE` `media_assets`, with explicit visibility defaulting to `'PUBLIC'`.
   - Posts with neither non-empty text nor any attached images MUST be rejected with `400 Bad Request`.
   - Every ID in `mediaAssetIds` MUST be verified server-side via `verifyOwnedPostAssets` / `syncPostMediaAttachments`:
     - Owned by another user → `403 Forbidden`.
     - Purpose is not `'POST_IMAGE'` (e.g., `'AVATAR'`) → `400 Bad Request`.
     - Already attached to a different post → `409 Conflict`.
     - Missing asset ID → `404 Not Found`.
     - Duplicate IDs or more than 4 IDs → `400 Bad Request`.
   - Creation is protected by CSRF same-origin validation and Redis sliding-window rate limit `RATE_LIMIT_POLICIES.postsCreate` (`20` requests / `10 min` per user, `failureMode: 'open'`).
2. **Per-Post Visibility Enforcement:**
   - `PUBLIC`: accessible to everyone (author, friends, followers, signed-in non-friends, and unauthenticated visitors).
   - `FRIENDS`: accessible **only** to the author and users who share an `ACCEPTED` row in `friendships` with the author. Pending friend requests and one-way `follows` relationships MUST NOT grant `FRIENDS` post visibility.
   - `ONLY_ME`: accessible **only** to the author.
   - Enforcement applies identically across `GET /api/posts/[id]`, `GET /api/users/[username]/posts`, SSR `/u/[username]`, and SSR `/posts/[id]`.
3. **Post Editing (`PATCH /api/posts/[id]`):**
   - Strictly restricted to the post's author. Any authenticated non-author receives `403 Forbidden`; unauthenticated callers receive `401 Unauthorized`; missing post ID returns `404 Not Found`.
   - Authors can update `content`, change `visibility` (`PUBLIC` / `FRIENDS` / `ONLY_ME`), and optionally pass `mediaAssetIds` to add, remove, or reorder attached images (`0..4`).
   - Omitting `mediaAssetIds` preserves currently attached images untouched; passing `mediaAssetIds: []` removes all attached images (valid only if `content` remains non-empty or `isShare === true`).
   - Attempting an edit that leaves an original post with both empty content and zero images MUST be rejected with `400 Bad Request`.
   - Successful edits update `edited_at = now()` and `updated_at = now()`.
   - Removed `media_assets` rows are deleted inside the DB transaction, and their `cloudinary_public_id` values are passed to `deleteCloudinaryAssetsBestEffort` post-commit so transient CDN failures never roll back the edit.
   - Visibility changes take effect immediately on subsequent reads; if visibility changed into or out of `PUBLIC`, Redis `cache:profile:<authorUsername>` is invalidated.
4. **Post Deletion (`DELETE /api/posts/[id]`):**
   - Strictly restricted to the post's author (`403 Forbidden` for non-authors, `401 Unauthorized` for unauthenticated, `404 Not Found` if missing).
   - Deletes the post row (cascading attached `media_assets`, `post_likes`, and `comments` in PostgreSQL) and executes post-commit `deleteCloudinaryAssetsBestEffort` for every attached image's `cloudinary_public_id`.
   - Invalidates Redis `cache:profile:<authorUsername>` if the deleted post was `PUBLIC`.
5. **Profile Timeline (`GET /api/users/[username]/posts` & `/u/[username]`):**
   - Returns the target user's visible posts in reverse-chronological order (`created_at DESC, id DESC`) using microsecond-safe keyset cursor pagination.
   - Never leaks private user fields (author objects strictly serialized from `PUBLIC_USER_COLUMNS`).
   - Owner viewing their own profile sees `PUBLIC`, `FRIENDS`, and `ONLY_ME` posts plus the interactive `PostComposer` at the top of their timeline.
   - Accepted friend sees `PUBLIC` and `FRIENDS` posts.
   - Non-friend (including follower-only) and unauthenticated visitor see `PUBLIC` posts only.
6. **Dedicated Post Detail Page (`/posts/[id]`):**
   - Server-rendered page available to both authenticated users (`AppShell`) and unauthenticated visitors (`PublicHeader`) for `PUBLIC` posts.
   - Non-public posts (`FRIENDS`/`ONLY_ME`) render only for authorized authenticated viewers and emit `noindex, nofollow` metadata. Unauthorized viewers or invalid/missing post IDs receive Next.js `notFound()` (`404`) with `noindex, nofollow`.
7. **Responsive 1-to-4 Image Photo Grid & Lightbox:**
   - Displays 1, 2, 3, or 4 attached images in balanced Facebook-style layouts across mobile (`375px`) and desktop (`1280px+`) viewports with zero horizontal overflow.
   - Clicking any image opens an accessible full-size Lightbox dialog with keyboard and button navigation across the post's images.
   - Multi-image uploads in the composer and edit dialog upload **one file per HTTP request** to `POST /api/uploads` (`purpose: 'POST_IMAGE'`) sequentially, keeping every request safely below Vercel's 4.5 MB payload limit.

## 4. Data & Interface Contracts

### Database Entities Used (No Schema Migration Required)
All tables, constraints, and indexes are already provisioned in `packages/db/src/schema/posts.ts` (`P1-S2`):
- `posts`: `id`, `author_id`, `content`, `visibility`, `is_share`, `shared_post_id`, `edited_at`, `created_at`, `updated_at`.
  - Indexed by `posts_author_created_id_idx (author_id, created_at DESC, id DESC)` and `posts_author_vis_created_id_idx (author_id, visibility, created_at DESC, id DESC)`.
- `media_assets`: `id`, `owner_id`, `purpose`, `attached_post_id`, `display_order`, `cloudinary_public_id`, `secure_url`, `mime_type`, `byte_size`, `width`, `height`, `created_at`.
  - Protected by `media_assets_attachment_check` and partial unique index `media_assets_post_order_uidx (attached_post_id, display_order) WHERE attached_post_id IS NOT NULL`.
- `friendships` (`P3-S1`): Queried via `areAcceptedFriends` for `FRIENDS` visibility verification.
- `post_likes`, `comments`: Count-aggregated in batched queries during post hydration.

### Serialized DTO Shapes
```ts
export interface PostAuthorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface PostMediaDto {
  id: string;
  secureUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  displayOrder: number;
}

export interface PostDto {
  id: string;
  author: PostAuthorDto;
  content: string | null;
  visibility: 'PUBLIC' | 'FRIENDS' | 'ONLY_ME';
  isShare: boolean;
  sharedPostId: string | null;
  media: PostMediaDto[];
  counts: {
    likes: number;
    comments: number;
    shares: number;
  };
  isAuthor: boolean;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedPostsResponse {
  items: PostDto[];
  nextCursor: string | null;
}
```
*(Note: `cloudinaryPublicId` is NEVER serialized in `PostMediaDto`; `author` NEVER includes `email` or private fields.)*

### REST API Endpoints
| Method & Path | Auth & Guards | Request Payload / Query | Success Response | Error Responses |
|---|---|---|---|---|
| `POST /api/posts` | CSRF + Session + `postsCreate` RL | `{ content?: string \| null, visibility?: 'PUBLIC' \| 'FRIENDS' \| 'ONLY_ME', mediaAssetIds?: uuid[] }` | `201 Created`: `{ post: PostDto }` | `400`, `401`, `403`, `404`, `409`, `429` |
| `GET /api/posts/[id]` | Optional Session | Path param `id: uuid` | `200 OK`: `{ post: PostDto }` | `404` (invalid/missing/unauthorized) |
| `PATCH /api/posts/[id]` | CSRF + Session + Author-only | `{ content?: string \| null, visibility?: 'PUBLIC' \| 'FRIENDS' \| 'ONLY_ME', mediaAssetIds?: uuid[] }` | `200 OK`: `{ post: PostDto }` | `400`, `401`, `403`, `404`, `409` |
| `DELETE /api/posts/[id]` | CSRF + Session + Author-only | Path param `id: uuid` | `200 OK`: `{ deleted: true, postId: string }` | `401`, `403`, `404` |
| `GET /api/users/[username]/posts` | Optional Session | Query: `cursor?: string`, `limit?: 1..50` (default `10`) | `200 OK`: `PaginatedPostsResponse` | `400` (bad cursor/limit), `404` (user not found) |

### UI & Accessibility Requirements
- Uses existing Tailwind CSS v4 + `shadcn/ui` OKLCH Light/Dark theme tokens (`Card`, `Button`, `Dialog`, `DropdownMenu`, `Avatar`, `Skeleton`, `EmptyState`).
- All interactive controls (visibility selector, photo upload/remove/reorder buttons, overflow menu, lightbox controls, edit/delete dialogs) have accessible labels, keyboard navigation, and `>= 44px` touch targets on mobile where applicable.
- Zero horizontal overflow across `375px` mobile and `1280px+` desktop viewports.
- Post content renders strictly as React-escaped text (`whitespace-pre-wrap break-words`)—never `dangerouslySetInnerHTML`.

## 5. Edge Cases, Error Handling & Security
- **Cross-User Media Hijacking:** Attempting to attach a `media_assets` ID owned by another user in `POST /api/posts` or `PATCH /api/posts/[id]` MUST fail with `403 Forbidden` inside `verifyOwnedPostAssets` before any post mutation commits.
- **Asset Purpose & Reuse Abuse:** Attempting to attach an `AVATAR` asset to a post fails with `400 Bad Request`; attempting to attach a `POST_IMAGE` already linked to another post fails with `409 Conflict`.
- **Image Reordering Collision Safety:** Reordering existing images during `PATCH /api/posts/[id]` MUST use `syncPostMediaAttachments` (which momentarily clears `attached_post_id` / `display_order` on kept rows inside the transaction before writing new `0..n-1` positions) so `media_assets_post_order_uidx` never throws a spurious unique violation.
- **No Private Post Existence Oracle:** `GET /api/posts/[id]` and SSR `/posts/[id]` return `404 Not Found` (with `noindex, nofollow` on SSR) for both nonexistent and unauthorized (`FRIENDS`/`ONLY_ME`) posts.
- **Strict Non-Author Mutation Rejection:** `PATCH /api/posts/[id]` and `DELETE /api/posts/[id]` explicitly return `403 Forbidden` when an authenticated user other than the author targets an existing post (regardless of post visibility).
- **One-Way Follower Isolation:** Following a user without an `ACCEPTED` `friendships` row MUST NEVER grant visibility to that user's `FRIENDS` posts.
- **Empty Post Prevention on Edit:** Editing an original post to clear `content` while also removing its last image MUST fail with `400 Bad Request` and leave the existing post and its Cloudinary images intact.
- **Best-Effort Cloudinary Cleanup:** Cloudinary asset destruction runs **after** the PostgreSQL transaction commits via `deleteCloudinaryAssetsBestEffort`. If Cloudinary returns a transient error or is unconfigured in a local/CI test environment, the DB edit/delete still succeeds and logs a structured warning without exposing credentials or stack traces.
- **XSS & Data Leakage Prevention:** Post body text is rendered as plain escaped text; `PostAuthorDto` uses `PUBLIC_USER_COLUMNS` exclusively; `PostMediaDto` omits `cloudinaryPublicId`; all API errors pass through `handleApiError` with `Cache-Control: no-store`.
- **Profile Cache Freshness:** Creating a `PUBLIC` post, deleting a `PUBLIC` post, or editing a post's visibility to/from `PUBLIC` invalidates `cache:profile:<authorUsername>` in Redis (best-effort, non-blocking).

## 6. Acceptance Criteria
- [ ] **AC-1 (Post Creation & Limits):** Authenticated users can create original posts via `POST /api/posts` and the UI `PostComposer` with text (`<= 5,000` chars), up to `4` sequentially uploaded `POST_IMAGE` assets, and explicit visibility (`PUBLIC` default, `FRIENDS`, `ONLY_ME`); empty posts, `> 5,000` char posts, `> 4` images, duplicate asset IDs, `AVATAR` assets, and rate-limit excess (`> 20 / 10 min`) are rejected server-side with accurate HTTP status codes (`400`/`429`).
- [ ] **AC-2 (Cross-User Media Ownership Enforcement):** Attempting to attach another user's `media_assets` ID in `POST /api/posts` or `PATCH /api/posts/[id]` is rejected server-side with `HTTP 403 Forbidden`, and attempting to attach an asset already linked to another post is rejected with `HTTP 409 Conflict`.
- [ ] **AC-3 (Author-Only Edit & Delete):** Non-authors receive `HTTP 403 Forbidden` when attempting to `PATCH` or `DELETE` another user's post; unauthenticated callers receive `HTTP 401 Unauthorized`.
- [ ] **AC-4 (Strict Per-Post Visibility Enforcement):** Across `GET /api/posts/[id]`, `GET /api/users/[username]/posts`, SSR `/u/[username]`, and SSR `/posts/[id]`:
  - `PUBLIC` posts are visible to everyone (including unauthenticated visitors).
  - `FRIENDS` posts are visible **only** to the author and accepted friends (never to unauthenticated visitors, pending requesters, or one-way followers who are not friends).
  - `ONLY_ME` posts are visible **only** to the author.
  - Non-public or inaccessible `/posts/[id]` routes return `404` and emit `noindex, nofollow` metadata.
- [ ] **AC-5 (Image Removal & Post Deletion Cleanup):** Editing a post to remove images (or reorder/add images up to 4) updates `edited_at`, removes dropped `media_assets` rows from PostgreSQL, and triggers post-commit best-effort Cloudinary deletion (`deleteCloudinaryAssetsBestEffort`); deleting a post removes its DB records and triggers post-commit best-effort Cloudinary cleanup for all attached images, and invalidates `cache:profile:<username>` when `PUBLIC` post count changes.
- [ ] **AC-6 (Responsive Photo Grid, Profile Timeline & Post Detail UI):** `PostPhotoGrid` renders 1, 2, 3, and 4 images cleanly with an accessible Lightbox viewer and zero horizontal overflow on mobile (`375px`) and desktop (`1280px+`); `/u/[username]` renders the visibility-filtered cursor-paginated timeline (with `PostComposer` on the owner's own profile); `/posts/[id]` renders full post details with author edit/delete flows and safe public author data (never leaking `email`).
- [ ] **AC-7 (Automated Test & Verification Coverage):** Unit tests, live PostgreSQL + Redis integration tests, and Playwright E2E tests (mobile + desktop) verify all happy paths, visibility boundaries, ownership rejections, Cloudinary cleanup triggers, and cursor pagination without duplicates/skips, and `atool verify P3-S2 --json` passes with exit code `0`.
