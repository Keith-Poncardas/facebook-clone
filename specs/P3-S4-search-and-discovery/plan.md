# Implementation Plan: P3-S4 — User & Public Post Search + Discover People

## 1. Technical Approach

### 1.1 Architectural Boundaries & Reuse
- **Zero Schema Migration Required:** All tables (`users`, `posts`, `friendships`, `follows`) and PostgreSQL `pg_trgm` GIN indexes (`users_username_trgm_idx`, `users_name_trgm_idx`, partial `posts_public_content_trgm_idx WHERE visibility = 'PUBLIC'`) are already live in `packages/db` from `P1-S2`.
- **Browser-Safe Shared Contracts (`packages/shared`):**
  - Keep `packages/shared/src/schemas/search.ts` & `packages/shared/src/cursor.ts` 100% browser-safe (pure TypeScript + Zod).
  - Reuse `searchTabSchema` and `searchQuerySchema` in `packages/shared/src/schemas/search.ts`, and add `discoverPeopleQuerySchema` (`cursor` optional `1..256`, coerced integer `limit` `1..50` default `20`).
  - Add `encodeRankedUserCursor` / `decodeRankedUserCursor` (`{ r: 0 | 1 | 2, t: isoUtcTimestamp, i: uuid }`) in `packages/shared/src/cursor.ts` (exported from `packages/shared/src/index.ts`) so user search orders deterministically by match quality tier without `OFFSET` and without floating-point similarity rounding drift.
  - Add `RATE_LIMIT_POLICIES.search` (`60` requests / `60s`, `failureMode: 'open'`, scope `'search'`) in `packages/shared/src/server/rate-limiter.ts`.
- **Pure DTO / Helper Boundary (`apps/web/src/lib/search-types.ts`):**
  - Keep `SearchUserItem`, `DiscoverPersonItem`, `SearchUsersResponse`, `SearchPostsResponse`, `DiscoverPeopleResponse`, `parseSearchTab`, and `escapeLikePattern` in a client-safe module free of `@repo/db` or server-only imports so both Server Components, Route Handlers, and Client Components can import them cleanly.
- **Domain Service Layer (`apps/web/src/lib/search.ts`):**
  - **SQL & Wildcard Safety:** Escape `\`, `%`, and `_` via `escapeLikePattern` and pass parameterized patterns into Drizzle `sql` expressions with `ILIKE ... ESCAPE '\'`.
  - **User Search (`searchUsers`):**
    - Normalizes `rawTerm = q.trim()` and `usernameTerm = rawTerm.startsWith('@') && rawTerm.length > 1 ? rawTerm.slice(1) : rawTerm`.
    - Matches `(users.name ILIKE :rawContains ESCAPE '\' OR users.username ILIKE :usernameContains ESCAPE '\')`.
    - Computes deterministic integer `matchRank` in SQL via `CASE`:
      - `0` when `lower(users.username) = lower(:usernameTerm)` (exact handle match)
      - `1` when `lower(users.username) LIKE lower(:usernamePrefix) ESCAPE '\' OR lower(users.name) LIKE lower(:rawPrefix) ESCAPE '\'` (prefix match)
      - `2` otherwise (substring match)
    - Selects strictly `PUBLIC_USER_COLUMNS` plus microsecond-precision UTC string `createdAtIso` (`to_char(users.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`) and `matchRank`.
    - Applies keyset predicate when `cursor` is provided (`(matchRank > :r) OR (matchRank = :r AND (created_at < :ts OR (created_at = :ts AND id < :id)))`), ordered by `(matchRank ASC, users.created_at DESC, users.id DESC)` with `LIMIT (limit + 1)`.
    - Batch-hydrates viewer relationships with `getViewerRelationshipsMap(db, viewerId, ids)` (at most **3 total queries** regardless of page size).
  - **Public Post Search (`searchPublicPosts`):**
    - Unconditionally applies `eq(posts.visibility, 'PUBLIC')`, `isNotNull(posts.content)`, and `sql\`${posts.content} ILIKE ${rawContains} ESCAPE '\\'\`` so PostgreSQL leverages `posts_public_content_trgm_idx` and **never leaks `FRIENDS` or `ONLY_ME` posts** (even for the author or accepted friends).
    - Uses microsecond-safe `(posts.created_at DESC, posts.id DESC)` keyset pagination via existing `encodeTimestampCursor` / `decodeTimestampCursor` with `LIMIT (limit + 1)`.
    - Hydrates matching rows via existing batched `hydratePosts(db, pageRows, viewerId)` (at most **8 total queries** regardless of page size — zero N+1, and any `PUBLIC` quote-share whose original post is deleted or non-public renders `{ status: 'UNAVAILABLE' }`).
  - **Discover People (`listDiscoverPeople`):**
    - Selects strictly `PUBLIC_USER_COLUMNS` + microsecond-precision `createdAtIso` from `users` where:
      - `ne(users.id, viewerId)`, AND
      - `NOT EXISTS (SELECT 1 FROM friendships f WHERE (f.user_low_id = :viewerId AND f.user_high_id = users.id) OR (f.user_high_id = :viewerId AND f.user_low_id = users.id))` (excludes both `ACCEPTED` friendships and `PENDING` incoming/outgoing requests while preserving strictly independent `follows`).
    - Ordered by `(users.created_at DESC, users.id DESC)` with keyset cursor (`encodeTimestampCursor` / `decodeTimestampCursor`) and `LIMIT (limit + 1)`.
    - Batch-hydrates relationships via `getViewerRelationshipsMap(db, viewerId, candidateIds)` (at most **3 total queries** — zero N+1).
- **Testable Route Handler Factory (`apps/web/src/lib/search-route-handlers.ts`):**
  - Mirrors `post-route-handlers.ts` and `social-route-handlers.ts`: dependency-injectable factories `createSearchGetHandler` and `createDiscoverPeopleGetHandler` enforcing `requireApiSession`, Redis rate limiting (`RATE_LIMIT_POLICIES.search` on `/api/search`), Zod query validation, `handleApiError`, and `Cache-Control: no-store`.
  - Thin Next.js App Router wrappers in `apps/web/src/app/api/search/route.ts` and `apps/web/src/app/api/discover/people/route.ts`.
- **Responsive UI & Shell Integration (`apps/web`):**
  - **No `useSearchParams` in `AppShell`:** Keep `AppShell` free of `useSearchParams()` so existing unit tests (`app-shell.test.tsx`) and static/dynamic pages using `AppShell` require zero Suspense wrapper changes. Desktop top navbar uses a controlled `<form role="search">` calling `router.push('/search?q=...')`; mobile top bar keeps the `44×44px` search `<Link href="/search">`.
  - **`DiscoverPeopleWidget` (`apps/web/src/components/search/discover-people-widget.tsx`):**
    - Replaces the Phase 3 placeholder card in `AppShell`'s default `rightSidebar`.
    - Accepts optional `initialItems?: DiscoverPersonItem[]` (SSR-seeded on `/feed` via `AppShell`'s optional `initialDiscoverPeople` prop so there is zero loading flicker on `/feed`). When omitted, fetches `/api/discover/people?limit=5` with `AbortController` cleanup, skeleton state, and quiet error fallback (so `app-shell.test.tsx` and non-network tests never emit unhandled rejections).
    - Renders compact suggested user rows (avatar, display name, `@username`, compact inline `RelationshipActions` with Add Friend + Follow) and a `"See all"` link to `/search`.
  - **SSR `/search` Page (`apps/web/src/app/search/page.tsx`) & `SearchView` (`apps/web/src/components/search/search-view.tsx`):**
    - Authenticated SSR page (`requirePageSession('/search')`, `robots: { index: false, follow: false }`).
    - Parses `?q=...&tab=users|posts`. When trimmed `q` is non-empty (`1..100` chars), preloads the initial search page on the server (`searchUsers` or `searchPublicPosts`); when `q` is empty, preloads initial `listDiscoverPeople` (`limit: 20`).
    - Client `SearchView` uses React 19 ESLint-clean state transitions (no synchronous `setState` inside `useEffect`; resets or switches cleanly via event handlers and URL sync with `router.replace`) to drive:
      - Search bar form (`input[type="search"]`, Clear button, Submit button).
      - Accessible `Users` / `Posts` tabs (`role="tablist"`, `role="tab"`, `aria-selected`).
      - **Users tab:** `SocialUserRow` list (reusing `RelationshipActions`) + `"Load more people"` pagination + empty state.
      - **Posts tab:** `PostCard` list (full Like, Share, Copy Link, Lightbox, Edit/Delete sync) + `"Load more posts"` pagination + empty state.
      - **Discover People section:** Shown when `q` is empty with `SocialUserRow` list + `"Load more suggestions"` pagination + empty state.
  - **`NewsfeedView` empty-state CTA update:** Add a `"Discover People"` link to `/search` alongside the existing `/friends` button.

---

## 2. Planned File Changes

### Create
- `apps/web/src/lib/search-types.ts` — Browser-safe DTOs (`SearchUserItem`, `DiscoverPersonItem`, `SearchUsersResponse`, `SearchPostsResponse`, `DiscoverPeopleResponse`), `parseSearchTab`, and `escapeLikePattern` helper.
- `apps/web/src/lib/search.ts` — Server-side PostgreSQL `pg_trgm` services (`searchUsers`, `searchPublicPosts`, `listDiscoverPeople`) with strict `PUBLIC_USER_COLUMNS`, `PUBLIC`-only post filtering, keyset cursors, and batched hydration.
- `apps/web/src/lib/search-route-handlers.ts` — Injectable Route Handler factories (`createSearchGetHandler`, `createDiscoverPeopleGetHandler`) with auth guards, Zod validation, search rate limiting, `Cache-Control: no-store`, and `handleApiError`.
- `apps/web/src/app/api/search/route.ts` — `GET /api/search` App Router endpoint.
- `apps/web/src/app/api/discover/people/route.ts` — `GET /api/discover/people` App Router endpoint.
- `apps/web/src/components/search/discover-people-widget.tsx` — Compact right-sidebar Discover People card with inline Add Friend & Follow controls and `"See all"` link to `/search`.
- `apps/web/src/components/search/search-view.tsx` — Responsive `/search` interactive UI (search form, Users/Posts tabs, `SocialUserRow` & `PostCard` results, Discover People directory, cursor Load More, empty/error states).
- `apps/web/src/app/search/page.tsx` — Authenticated SSR `/search` page (`noindex, nofollow`, URL query hydration, wrapped in `<AppShell>`).
- `packages/shared/src/__tests__/search-schemas.test.ts` — Unit tests for `searchQuerySchema`, `discoverPeopleQuerySchema`, `encodeRankedUserCursor`/`decodeRankedUserCursor`, and `RATE_LIMIT_POLICIES.search`.
- `apps/web/src/__tests__/search-route-handlers.test.ts` — Unit tests for `GET /api/search` & `GET /api/discover/people` (auth `401`, validation `400`, rate limit `429`, `Cache-Control: no-store`, `escapeLikePattern`, privacy assertions).
- `apps/web/src/__tests__/search-discovery.integration.test.ts` — Live PostgreSQL + Redis integration tests covering `pg_trgm` user search ranking, `PUBLIC`-only post search non-leakage (`FRIENDS`/`ONLY_ME` never leaked even to friend/author), LIKE wildcard escaping (`%`, `_`, `\`), multi-page keyset cursor pagination, Discover People exclusions (self + accepted friends + pending requests; follows preserved), constant query counts (`<= 3` / `<= 8`), and search rate limiting.
- `apps/web/src/components/search/__tests__/search-discovery-ui.test.tsx` — React Testing Library component tests for `SearchView`, `DiscoverPeopleWidget`, and `AppShell` header search form submission.
- `apps/web/e2e/search-discovery.spec.ts` — Playwright E2E tests across `desktop-chromium` and `mobile-chromium` verifying header search navigation, User search & inline Follow/Add Friend without email leakage, Public Post search non-leakage of `FRIENDS`/`ONLY_ME` posts, Discover People sidebar/page actions & post-request exclusion, Light/Dark styling, and zero horizontal overflow.

### Modify
- `packages/shared/src/schemas/search.ts` — Add `discoverPeopleQuerySchema` and `DiscoverPeopleQueryInput`.
- `packages/shared/src/cursor.ts` — Add `RankedUserCursorPayload`, `encodeRankedUserCursor`, and `decodeRankedUserCursor`.
- `packages/shared/src/index.ts` — Export `encodeRankedUserCursor`, `decodeRankedUserCursor`, and `RankedUserCursorPayload`.
- `packages/shared/src/server/rate-limiter.ts` — Add `RATE_LIMIT_POLICIES.search` (`60` / `60s`, `failureMode: 'open'`).
- `apps/web/src/components/layout/nav-items.ts` — Flip `/search` `prefetch` from `false` to `true`.
- `apps/web/src/components/layout/app-shell.tsx` — Upgrade desktop search link into `<form role="search">` input submitting to `/search?q=...`, accept optional `initialDiscoverPeople?: DiscoverPersonItem[]`, and replace the Phase 3 `"Discover People"` placeholder card with `<DiscoverPeopleWidget />`.
- `apps/web/src/app/feed/page.tsx` — Preload `listDiscoverPeople` (`limit: 5`) alongside `listNewsfeedPosts` and pass `initialDiscoverPeople` to `<AppShell>` so the right sidebar renders immediately on `/feed` with zero flicker.
- `apps/web/src/components/posts/newsfeed-view.tsx` — Add a `"Discover People"` CTA button linking to `/search` in the empty feed state.

---

## 3. Data & Migration Plan
- **None.** All required tables, columns, and `pg_trgm` indexes (`users_username_trgm_idx`, `users_name_trgm_idx`, partial `posts_public_content_trgm_idx`) are already deployed in `packages/db` from `P1-S2`.

---

## 4. Verification & Test Strategy

| Acceptance Criterion | Automated Test Coverage |
|---|---|
| **AC-1 (User Search & Safe Projection)** | `packages/shared/src/__tests__/search-schemas.test.ts` (cursor codec + schema), `apps/web/src/__tests__/search-discovery.integration.test.ts` (exact/prefix/substring ranking, `@username`, multi-page keyset cursor, zero `email` keys, `<= 3` query count), `apps/web/e2e/search-discovery.spec.ts` (SSR/DOM zero email leak) |
| **AC-2 (Strict `PUBLIC`-Only Post Search)** | `apps/web/src/__tests__/search-discovery.integration.test.ts` (creates `PUBLIC`, `FRIENDS`, `ONLY_ME` posts with identical keyword; asserts `searchPublicPosts` returns `PUBLIC` only even when called by accepted friend or post author; verifies `<= 8` batched query count & `UNAVAILABLE` reshare handling), `apps/web/e2e/search-discovery.spec.ts` (Posts tab shows `PUBLIC` post only) |
| **AC-3 (LIKE Wildcard & Input Security)** | `apps/web/src/__tests__/search-route-handlers.test.ts` (`401` unauth, `400` empty/`>100` `q`/invalid `tab`/malformed cursor, `429` rate limit, `Cache-Control: no-store`, `escapeLikePattern`), `apps/web/src/__tests__/search-discovery.integration.test.ts` (`%` and `_` literal queries do not dump unrelated rows), `apps/web/e2e/search-discovery.spec.ts` (unauth `/search` redirect) |
| **AC-4 (Discover People Exclusions & Pagination)** | `apps/web/src/__tests__/search-discovery.integration.test.ts` (excludes self, accepted friends, incoming & outgoing pending requests; retains independent follows with `isFollowing: true`; keyset pagination; zero `email` leak; `<= 3` query count) |
| **AC-5 (Working Inline Social Actions)** | `apps/web/src/components/search/__tests__/search-discovery-ui.test.tsx` (inline Add Friend / Follow state updates in `DiscoverPeopleWidget` & `SearchView`), `apps/web/e2e/search-discovery.spec.ts` (clicks Add Friend & Follow on Discover People + Search results, reloads to confirm persistence & exclusion) |
| **AC-6 (Header Search Input & Responsive UX)** | `apps/web/src/components/search/__tests__/search-discovery-ui.test.tsx` (header search submit → `/search?q=...`, tab switch, Load More), `apps/web/src/__tests__/app-shell.test.tsx` (regression pass), `apps/web/e2e/search-discovery.spec.ts` (both `desktop-chromium` 1280×720 and `mobile-chromium` 375×812 — zero horizontal overflow, touch target sizing, tab switch, header search) |
| **AC-7 (Automated Verification)** | `atool verify P3-S4 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) + `pnpm web:test:integration` + `pnpm test:e2e` |
