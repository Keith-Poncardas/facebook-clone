---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T08:04:01Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P3-S4 — User & Public Post Search + Discover People

## 1. Traceability
- **Roadmap Phase:** `PHASE-3` (*Social Graph, Posts, Newsfeed & Discovery*)
- **Specification ID:** `P3-S4` (`search-and-discovery`)
- **Depends On:** `P3-S3` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 3 (Authenticated user capabilities vs unauthenticated privacy boundary)
  - `docs/context/project-context.md` Section 4.4 & Section 4.5 (Safe public profile projections; strictly independent Friends and Following systems)
  - `docs/context/project-context.md` Section 4.6 (User & Public Post Search via PostgreSQL `ILIKE` / `pg_trgm`; Discover People preventing an empty-feed dead end)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (Zod input validation, parameterized Drizzle queries, Redis rate limiting, cursor-based pagination, zero N+1 batched queries, XSS-safe UGC rendering)
  - `docs/database/architecture.md` Section 2.1 (`users` safe projection), Section 2.2 (`posts` visibility), Section 2.4 (`friendships`, `follows`), Section 3.1 (#4 Search & Discovery access patterns), Section 5.1 (`users_username_trgm_idx`, `users_name_trgm_idx`, partial `posts_public_content_trgm_idx WHERE visibility = 'PUBLIC'`), Section 5.2 (Keyset cursor pagination everywhere — zero `OFFSET`)
  - `.agentic/memory/decisions.md` `ADR-003`, `ADR-004`, `ADR-005`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P3-S4`)

## 2. Objective & Scope

### Objective
Deliver lightweight, indexed PostgreSQL (`pg_trgm`) search across registered users (by display name and username) and `PUBLIC` posts (by post content) alongside a **Discover People** directory and right-sidebar widget with working inline **Add Friend** and **Follow** actions—enforcing strict privacy boundaries (`PUBLIC_USER_COLUMNS` only; `PUBLIC` posts only), keyset cursor pagination, constant batched query counts, and responsive mobile-first & desktop UI.

### In Scope
- **Shared Validation, Cursor & Rate-Limit Contracts (`packages/shared`):**
  - Reuse and verify `searchTabSchema` (`'users' | 'posts'`) and `searchQuerySchema` (`q` trimmed `1..100` chars, `tab` default `'users'`, `cursor`, coerced `limit` `1..50` default `20`) in `packages/shared/src/schemas/search.ts`.
  - Add `discoverPeopleQuerySchema` in `packages/shared/src/schemas/search.ts` (`cursor` optional `1..256`, coerced `limit` `1..50` default `LIMITS.DEFAULT_PAGE_SIZE = 20`).
  - Add browser-safe keyset cursor codec `encodeRankedUserCursor` / `decodeRankedUserCursor` in `packages/shared/src/cursor.ts` for match-rank-ordered user search (`{ r: 0 | 1 | 2, t: isoTimestamp, i: uuid }`), reusing `encodeTimestampCursor` / `decodeTimestampCursor` for post search and Discover People.
  - Add `RATE_LIMIT_POLICIES.search` (`60` requests / `60s`, `failureMode: 'open'`, scope `'search'`) in `packages/shared/src/server/rate-limiter.ts`.
- **Search & Discovery Domain Services (`apps/web/src/lib/search.ts` & `apps/web/src/lib/search-types.ts`):**
  - `escapeLikePattern(raw: string)` helper escaping `\`, `%`, and `_` so user-supplied wildcard characters are treated literally with `ESCAPE '\'`.
  - `searchUsers(deps, viewerId, options)`:
    - Matches `users.name ILIKE :rawPattern ESCAPE '\'` OR `users.username ILIKE :usernamePattern ESCAPE '\'` (where `usernamePattern` strips a single leading `@` when `q.startsWith('@') && q.length > 1`, so both `alice` and `@alice` match `@alice`), backed by `users_name_trgm_idx` and `users_username_trgm_idx`.
    - Strictly projects `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`, `bio`, `createdAt`) — NEVER queries or exposes `email`, `emailVerified`, `avatarAssetId`, `themePreference`, or auth provider fields.
    - Orders deterministically by match quality tier (`0` = exact case-insensitive username match, `1` = username or name prefix match, `2` = general substring match) then `(users.created_at DESC, users.id DESC)` using microsecond-safe keyset cursor pagination (`encodeRankedUserCursor` / `decodeRankedUserCursor`, zero `OFFSET`).
    - Batch-hydrates viewer relationships via `getViewerRelationshipsMap(db, viewerId, matchedIds)` (at most 2 queries — zero N+1).
  - `searchPublicPosts(deps, viewerId, options)`:
    - Strictly filters `posts.visibility = 'PUBLIC'` AND `posts.content IS NOT NULL` AND `posts.content ILIKE :rawPattern ESCAPE '\'`, backed by the partial GIN trigram index `posts_public_content_trgm_idx`.
    - **NEVER returns `FRIENDS` or `ONLY_ME` posts**, even when the authenticated searcher is the post author or an accepted friend.
    - Orders deterministically by `(posts.created_at DESC, posts.id DESC)` with microsecond-safe keyset cursor pagination (`encodeTimestampCursor` / `decodeTimestampCursor`, zero `OFFSET`).
    - Hydrates matching posts via batched `hydratePosts(db, pageRows, viewerId)` (zero N+1 queries; embedded `sharedPost` strictly enforces `visibility === 'PUBLIC'` or renders `{ status: 'UNAVAILABLE' }`).
  - `listDiscoverPeople(deps, viewerId, options)`:
    - Selects registered users strictly projected via `PUBLIC_USER_COLUMNS` excluding:
      1. `viewerId` (self), AND
      2. Any user who currently has a `friendships` row with `viewerId` (both `ACCEPTED` friendships AND `PENDING` incoming/outgoing friend requests), via an indexed `NOT EXISTS` predicate.
    - Keeps Friendship and Following strictly independent: users the viewer already follows (without a friendship or pending request) remain eligible with their accurate `isFollowing: true` relationship state.
    - Orders deterministically by `(users.created_at DESC, users.id DESC)` with microsecond-safe keyset cursor pagination (`encodeTimestampCursor` / `decodeTimestampCursor`, zero `OFFSET`).
    - Batch-hydrates viewer relationships via `getViewerRelationshipsMap(db, viewerId, candidateIds)` (zero N+1).
- **Authenticated API Endpoints (`apps/web/src/app/api/`):**
  - `GET /api/search?q=<query>&tab=users|posts&cursor=<opaque>&limit=<1..50>`:
    - Enforces `requireApiSession` (`401 Unauthorized` when unauthenticated).
    - Enforces `RATE_LIMIT_POLICIES.search` keyed by `viewerId` (`429 Too Many Requests` with `Retry-After` on burst).
    - Validates query parameters with `searchQuerySchema` (`400 Bad Request` for empty/whitespace/oversized `q`, invalid `tab`, invalid `limit`, or malformed `cursor`).
    - Returns `200 OK` with `Cache-Control: no-store` and typed payload:
      - `tab: 'users'` → `{ tab: 'users', query, items: SearchUserItem[], nextCursor: string | null }`
      - `tab: 'posts'` → `{ tab: 'posts', query, items: PostDto[], nextCursor: string | null }`
  - `GET /api/discover/people?cursor=<opaque>&limit=<1..50>`:
    - Enforces `requireApiSession` (`401 Unauthorized` when unauthenticated).
    - Validates query parameters with `discoverPeopleQuerySchema` (`400 Bad Request` on invalid `limit` or malformed `cursor`).
    - Returns `200 OK` with `Cache-Control: no-store` and `{ items: DiscoverPersonItem[], nextCursor: string | null }`.
- **Responsive UI Components & Pages (`apps/web`):**
  - **Header Search Input (`AppShell`):**
    - Upgrades the desktop top navbar search pill in `apps/web/src/components/layout/app-shell.tsx` into a live `<form role="search">` with an accessible `<input type="search" aria-label="Search SocialBook">` that navigates to `/search?q=<encoded>` on submit.
    - Keeps the touch-friendly `44×44px` mobile top-bar search button linking directly to `/search` (preventing header overflow on `375px` screens), and enables `prefetch: true` on the `/search` nav item in `nav-items.ts`.
  - **Desktop Right-Sidebar `DiscoverPeopleWidget` (`apps/web/src/components/search/discover-people-widget.tsx`):**
    - Replaces the Phase 3 `"Discover People"` placeholder card in `AppShell`'s default right sidebar.
    - Displays up to 5 suggested people (avatar, display name, `@username`, compact inline **Add Friend** and **Follow** controls reusing `RelationshipActions`, plus a `"See all"` link to `/search`).
    - Supports optional SSR-passed `initialDiscoverPeople` (when provided by parent page) or fetches `GET /api/discover/people?limit=5` gracefully on the client with skeleton loading and non-blocking error fallback.
  - **`/search` Page (`apps/web/src/app/search/page.tsx`) & `SearchView` (`apps/web/src/components/search/search-view.tsx`):**
    - Authenticated SSR page (`requirePageSession('/search')`, `robots: { index: false, follow: false }`) wrapped in `<AppShell>`.
    - Reads URL search params (`?q=...&tab=users|posts`) and SSR-hydrates either initial search results (when `q` is non-empty) or initial **Discover People** suggestions (when `q` is empty).
    - Responsive search bar form (with clear button and 100-char max) + accessible `Users` and `Posts` tabs (`role="tablist"`, `aria-selected`) synced with URL query params.
    - **Users tab:** Renders matched profiles with `SocialUserRow` (inline Add Friend / Follow / Cancel / Accept / Reject controls, linking to `/u/[username]`) + `"Load more people"` cursor pagination + empty state.
    - **Posts tab:** Renders matched `PUBLIC` posts with `PostCard` (full Like/Unlike, Share/Quote-Share, Copy Link, `SharedPostEmbed`, `PostPhotoGrid` + Lightbox, edit/delete sync) + `"Load more posts"` cursor pagination + empty state.
    - **Discover People section:** Shown prominently on `/search` when `q` is empty (making Discover People first-class on mobile/tablet where the right sidebar is hidden, as well as a full-directory view on desktop), with `SocialUserRow` controls and `"Load more suggestions"` cursor pagination.
    - Update `NewsfeedView` empty-state CTA on `/feed` to include a direct `"Discover People"` link to `/search` alongside `/friends`.

### Out of Scope
- External search engines (Elasticsearch, Meilisearch, Algolia, Typesense) — v1 uses PostgreSQL `pg_trgm` only.
- Unauthenticated public search endpoint or crawler indexing of `/search` (public SEO indexing is strictly `/u/[username]` and `PUBLIC` `/posts/[id]`, finalized in `P6-S1`).
- Searching comments, messages, notifications, or private (`FRIENDS` / `ONLY_ME`) posts.
- Mutual-friend count ranking algorithms, ML recommendations, or user blocking filters (user blocking is deferred to v2).
- Real-time notifications triggered by friend requests / follows (implemented in `P5-S3`).

## 3. Functional Requirements

1. **User Search (`tab=users`):**
   - Given a non-empty trimmed query `q` (`1..100` characters), returns registered users whose `name` or `username` partially matches `q` (case-insensitive).
   - Leading `@` in `q` (e.g., `@alice`) matches username `alice` as well as any display name containing `@alice`.
   - Results are ordered by deterministic match quality:
     1. Tier `0`: Exact case-insensitive `username` match.
     2. Tier `1`: Case-insensitive `username` or `name` prefix match.
     3. Tier `2`: General case-insensitive substring match.
     Ties within a tier are broken by `(created_at DESC, id DESC)`.
   - Every returned user includes `user: SocialUserSummary` (strictly `PUBLIC_USER_COLUMNS`: `id`, `name`, `username`, `image`, `bio`, `createdAt`) and `relationship: ViewerRelationship` (`friendshipStatus`, `isFollowing`, `isFollowedBy`).
   - Users can trigger Add Friend, Cancel Request, Accept/Reject, Unfriend, and Follow/Unfollow directly inline on search results without leaving `/search`, preserving strict independence between Friends and Following.
   - Supports cursor pagination (`nextCursor`) with zero duplicate or skipped rows across pages.

2. **Public Post Search (`tab=posts`):**
   - Given a non-empty trimmed query `q` (`1..100` characters), returns posts where **`posts.visibility = 'PUBLIC'` AND `posts.content` contains `q` (case-insensitive)**.
   - **Strict Privacy Boundary:** Posts with `visibility = 'FRIENDS'` or `visibility = 'ONLY_ME'` MUST NEVER appear in post search results under any circumstance—not even when the authenticated searcher is the post's author or an accepted friend of the author.
   - Results are ordered reverse-chronologically by `(posts.created_at DESC, posts.id DESC)` and hydrated via `hydratePosts(db, pageRows, viewerId)` so each result renders identically to feed/profile `PostCard` items (author summary, photos, like count, `viewerHasLiked`, share count, comment count, and `sharedPost` respecting `PUBLIC`-only embedding).
   - Supports cursor pagination (`nextCursor`) with zero duplicate or skipped rows across pages.

3. **Discover People (`GET /api/discover/people`, Sidebar Widget, and `/search` Discovery Section):**
   - Returns registered accounts excluding:
     - The authenticated viewer (`users.id <> viewerId`).
     - Any user who already has an `ACCEPTED` friendship or a `PENDING` friend request (incoming or outgoing) with the viewer.
   - Strictly projects `PUBLIC_USER_COLUMNS` and batch-hydrates `relationship: ViewerRelationship` (`friendshipStatus: 'NONE'`, plus accurate `isFollowing` and `isFollowedBy`).
   - Ordered deterministically by `(users.created_at DESC, users.id DESC)` with keyset cursor pagination (`nextCursor`).
   - Inline **Add Friend** and **Follow** buttons work directly inside both the desktop right-sidebar `DiscoverPeopleWidget` and the `/search` Discover People section:
     - Clicking **Add Friend** sends a friend request (`POST /api/friends/requests`) and updates the button state to **Cancel Request** (without altering Follow status). Once a request or friendship exists, subsequent fetches of `GET /api/discover/people` exclude that user.
     - Clicking **Follow** toggles follow status (`POST /api/follows` / `DELETE /api/follows/[userId]`) independently without creating a friend request.

4. **Header Search Input & `/search` Navigation:**
   - Desktop header (`>= 768px`) renders a functional search input form; pressing Enter (or clicking submit) navigates to `/search?q=<encodedQuery>` (preserving active `tab` if already on `/search`).
   - Mobile header (`< 768px`) renders a touch-friendly search icon button navigating to `/search`, where the search input is immediately accessible at the top of the page.
   - Submitting a search query on `/search` updates the URL (`?q=...&tab=...`) so browser refresh, back/forward navigation, and shared in-app links restore the exact query and active tab.
   - Clearing the search input returns `/search` to the **Discover People** discovery state.

## 4. Data & Interface Contracts

### 4.1 Database Entities & Indexes Used (No Schema Migration Required)
All required tables, columns, and PostgreSQL `pg_trgm` indexes were created in `P1-S2`:
- `users`:
  - `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`, `bio`, `createdAt`)
  - `users_username_trgm_idx` — GIN `(username gin_trgm_ops)`
  - `users_name_trgm_idx` — GIN `(name gin_trgm_ops)`
- `posts`:
  - `posts_public_content_trgm_idx` — Partial GIN `(content gin_trgm_ops) WHERE visibility = 'PUBLIC'`
- `friendships` & `follows`:
  - `friendships_canonical_pair_uidx`, `friendships_low_status_idx`, `friendships_high_status_idx`
  - `follows` PK `(follower_id, following_id)` & `follows_following_created_idx`

### 4.2 Shared Schemas & Cursor Contracts (`packages/shared`)
- `searchTabSchema`: `z.enum(['users', 'posts'])`
- `searchQuerySchema`:
  ```ts
  {
    q: string;        // trimmed, 1..100 chars
    tab: 'users' | 'posts'; // default 'users'
    cursor?: string;  // opaque base64url cursor, 1..256 chars
    limit: number;    // coerced int 1..50, default 20
  }
  ```
- `discoverPeopleQuerySchema`:
  ```ts
  {
    cursor?: string;  // opaque base64url cursor, 1..256 chars
    limit: number;    // coerced int 1..50, default 20
  }
  ```
- `encodeRankedUserCursor({ rank: 0 | 1 | 2, timestamp: Date | string, id: string })` / `decodeRankedUserCursor(cursor: string)`:
  - Encodes/decodes base64url JSON `{ r: 0 | 1 | 2, t: ISO8601UTC, i: uuid }`; throws `AppError.badRequest('Invalid pagination cursor.')` on any tampered, truncated, or malformed cursor.
- `RATE_LIMIT_POLICIES.search`: `{ scope: 'search', limit: 60, windowSeconds: 60, failureMode: 'open' }`.

### 4.3 HTTP API Endpoints (`apps/web`)

| Method & Path | Auth / CSRF / Rate Limit | Query Params | Success Response | Error Responses |
|---|---|---|---|---|
| `GET /api/search` | `requireApiSession`, `RATE_LIMIT_POLICIES.search`, `Cache-Control: no-store` | `q` (required, 1..100), `tab` (`users` \| `posts`, default `users`), `cursor` (optional), `limit` (`1..50`, default `20`) | `200 OK`: `{ tab: 'users', query, items: SearchUserItem[], nextCursor }` OR `{ tab: 'posts', query, items: PostDto[], nextCursor }` | `400` (empty/long `q`, invalid `tab`/`limit`/`cursor`), `401`, `429` (`Retry-After`) |
| `GET /api/discover/people` | `requireApiSession`, `Cache-Control: no-store` | `cursor` (optional), `limit` (`1..50`, default `20`) | `200 OK`: `{ items: DiscoverPersonItem[], nextCursor: string \| null }` | `400` (invalid `limit`/`cursor`), `401` |

### 4.4 Response DTO Shapes (`apps/web/src/lib/search-types.ts`)
```ts
export interface SearchUserItem {
  user: SocialUserSummary;        // STRICTLY PUBLIC_USER_COLUMNS (no email)
  relationship: ViewerRelationship;
}

export interface DiscoverPersonItem {
  user: SocialUserSummary;        // STRICTLY PUBLIC_USER_COLUMNS (no email)
  relationship: ViewerRelationship;
}

export interface SearchUsersResponse {
  tab: 'users';
  query: string;
  items: SearchUserItem[];
  nextCursor: string | null;
}

export interface SearchPostsResponse {
  tab: 'posts';
  query: string;
  items: PostDto[];
  nextCursor: string | null;
}

export interface DiscoverPeopleResponse {
  items: DiscoverPersonItem[];
  nextCursor: string | null;
}
```

## 5. Edge Cases, Error Handling & Security

- **Private Field Non-Disclosure:** User search and Discover People MUST use `PUBLIC_USER_COLUMNS` exclusively. API JSON responses and SSR HTML MUST NEVER contain `email`, `emailVerified`, `password`, OAuth tokens, or private account settings.
- **Zero Non-Public Post Leakage:** Post search unconditionally enforces `posts.visibility = 'PUBLIC'` at the SQL layer. Even if a user searches for exact text from their own `ONLY_ME` post or a friend's `FRIENDS` post, that post MUST NOT be returned in `GET /api/search?tab=posts`.
- **Reshared Post Visibility Leakage:** If a `PUBLIC` quote-share matches `q` in its commentary, `hydratePosts` ensures its embedded `sharedPost` is stripped to `{ status: 'UNAVAILABLE' }` if the original post was deleted or downgraded to `FRIENDS`/`ONLY_ME`.
- **SQL Injection & LIKE Wildcard Escaping:** All queries are parameterized via Drizzle ORM. Literal `%`, `_`, and `\` in `q` are escaped before constructing `ILIKE` patterns with `ESCAPE '\'`, so searching `%` or `_` only matches records literally containing `%` or `_` rather than dumping all rows.
- **Short Queries (1–2 chars) & Special Characters:** Queries of 1–2 characters (e.g., `a`, `js`) are valid (`LIMITS.SEARCH_QUERY_MIN_LENGTH = 1`) and return accurate `ILIKE` matches without erroring; queries exceeding 100 characters or consisting solely of whitespace are rejected with `400 Bad Request`.
- **Unauthenticated Access:** `GET /api/search` and `GET /api/discover/people` return `401 Unauthorized`; `/search` redirects cleanly to `/auth/sign-in?callbackUrl=...` and emits `noindex, nofollow`.
- **Tampered Cursors & Pagination Stability:** Malformed, cross-type (e.g., passing a post cursor to user search), or truncated cursors return `400 Bad Request`. Keyset cursors preserve microsecond UTC precision so items created in the same millisecond are never duplicated or skipped across pages.
- **Rate Limiting & Sanitized Errors:** Excessive `GET /api/search` bursts return `429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers. All unexpected errors pass through `handleApiError` (no stack traces or raw SQL details in responses).
- **Responsive & Accessible UI:**
  - Zero horizontal overflow on mobile (`375px`) and desktop (`1280px+`).
  - All interactive controls meet `>= 44×44px` (`min-h-11`) touch targets on mobile.
  - Search forms use semantic `<form role="search">` and accessible labels; tab switcher uses `role="tablist"` / `role="tab"` / `aria-selected`; error messages render inside `role="alert"`.
  - Light and Dark mode contrast uses existing OKLCH semantic Tailwind tokens (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`).
  - `DiscoverPeopleWidget` inside `AppShell` handles loading, empty, and network-error states gracefully without blocking page navigation or crashing non-search views.

## 6. Acceptance Criteria

- [ ] **AC-1 (User Search & Safe Projection):** `GET /api/search?q=...&tab=users` and the `/search` Users tab match partial display names and usernames (including `@username` queries) backed by `pg_trgm` indexes, ordered deterministically by match quality with cursor pagination, and NEVER expose `email` or other private fields in API JSON or SSR HTML.
- [ ] **AC-2 (Strict `PUBLIC`-Only Post Search):** `GET /api/search?q=...&tab=posts` and the `/search` Posts tab match `PUBLIC` post content via the partial `posts_public_content_trgm_idx` index, hydrate results via batched `hydratePosts` (zero N+1 queries), and NEVER return `FRIENDS` or `ONLY_ME` posts—even when the searcher is an accepted friend or the post author.
- [ ] **AC-3 (LIKE Wildcard & Input Security):** Literal `%`, `_`, and `\` characters in search queries are escaped safely (never acting as unescaped SQL wildcards); empty/whitespace or `>100`-character queries, invalid tabs, and malformed cursors return `400 Bad Request`; unauthenticated requests to `/api/search` and `/api/discover/people` return `401 Unauthorized`; `/search` redirects unauthenticated visitors to sign-in.
- [ ] **AC-4 (Discover People Exclusions & Pagination):** `GET /api/discover/people`, the desktop right-sidebar `DiscoverPeopleWidget`, and the `/search` Discover People section display suggested accounts excluding `viewerId` and any user with an `ACCEPTED` friendship or `PENDING` friend request with `viewerId`, strictly projecting `PUBLIC_USER_COLUMNS` with cursor pagination and zero N+1 queries.
- [ ] **AC-5 (Working Inline Social Actions):** Users can click **Add Friend** (and Cancel/Accept/Reject) and **Follow / Unfollow** directly on both Discover People items (sidebar widget & `/search`) and User Search results, preserving strict independence between Friends and Following.
- [ ] **AC-6 (Header Search Input & Responsive UX):** Desktop top navbar includes a functional search input navigating to `/search?q=...`, mobile top bar provides touch-friendly access to `/search`, and `/search` supports Users/Posts tab switching, Load More pagination, Light/Dark styling, and zero horizontal overflow across mobile (`375px`) and desktop (`1280px+`) viewports.
- [ ] **AC-7 (Automated Verification):** Unit, live PostgreSQL + Redis integration (including `FRIENDS`/`ONLY_ME` non-leakage, LIKE wildcard escaping, cursor pagination, Discover exclusions, and constant query count), component, and desktop + mobile Playwright E2E tests pass cleanly alongside `atool verify P3-S4`.
