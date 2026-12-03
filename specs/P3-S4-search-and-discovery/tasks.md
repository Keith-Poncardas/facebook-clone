# Implementation Tasks: P3-S4 — User & Public Post Search + Discover People

- [x] **Task 1: Shared search schemas, ranked-user keyset cursor & search rate-limit policy (`packages/shared`)**
  - Add `discoverPeopleQuerySchema` to `packages/shared/src/schemas/search.ts`.
  - Add `encodeRankedUserCursor` / `decodeRankedUserCursor` (`RankedUserCursorPayload`) to `packages/shared/src/cursor.ts` and re-export from `packages/shared/src/index.ts`.
  - Add `RATE_LIMIT_POLICIES.search` (`60 / 60s`, `failureMode: 'open'`) to `packages/shared/src/server/rate-limiter.ts`.
  - Add unit tests in `packages/shared/src/__tests__/search-schemas.test.ts`.

- [x] **Task 2: Browser-safe search DTOs & PostgreSQL `pg_trgm` Search / Discover services (`apps/web/src/lib/`)**
  - Create `apps/web/src/lib/search-types.ts` with response DTOs, `parseSearchTab`, and `escapeLikePattern`.
  - Create `apps/web/src/lib/search.ts` implementing `searchUsers` (strict `PUBLIC_USER_COLUMNS`, `@username` support, literal LIKE escaping, match-rank keyset pagination, batched `getViewerRelationshipsMap`), `searchPublicPosts` (unconditional `visibility = 'PUBLIC'`, keyset pagination, batched `hydratePosts`), and `listDiscoverPeople` (excludes self + accepted/pending friendships via `NOT EXISTS`, strict `PUBLIC_USER_COLUMNS`, keyset pagination, batched `getViewerRelationshipsMap`).

- [x] **Task 3: Authenticated API routes & route-handler unit tests (`apps/web/src/app/api/`)**
  - Create `apps/web/src/lib/search-route-handlers.ts` (`createSearchGetHandler`, `createDiscoverPeopleGetHandler` with `requireApiSession`, `RATE_LIMIT_POLICIES.search`, Zod validation, `Cache-Control: no-store`, `handleApiError`).
  - Wire `apps/web/src/app/api/search/route.ts` (`GET /api/search`) and `apps/web/src/app/api/discover/people/route.ts` (`GET /api/discover/people`).
  - Add unit tests in `apps/web/src/__tests__/search-route-handlers.test.ts`.

- [x] **Task 4: `DiscoverPeopleWidget`, `AppShell` header search input & `/feed` sidebar integration**
  - Create `apps/web/src/components/search/discover-people-widget.tsx` (compact right-sidebar widget with inline Add Friend & Follow controls, skeleton loading, graceful fallback, and `"See all"` link to `/search`).
  - Update `apps/web/src/components/layout/nav-items.ts` (`prefetch: true` on `/search`) and `apps/web/src/components/layout/app-shell.tsx` (desktop `<form role="search">` header input navigating to `/search?q=...`, optional `initialDiscoverPeople` prop, live `DiscoverPeopleWidget` replacing the Phase 3 placeholder).
  - Update `apps/web/src/app/feed/page.tsx` to preload `initialDiscoverPeople` in parallel with `listNewsfeedPosts`, and update `apps/web/src/components/posts/newsfeed-view.tsx` empty state to link to `/search`.

- [x] **Task 5: Responsive `/search` SSR page & interactive `SearchView`**
  - Create `apps/web/src/components/search/search-view.tsx` (responsive search form with clear/submit, accessible `Users` and `Posts` tabs synced with URL params, `SocialUserRow` user results, `PostCard` public post results, prominent Discover People directory when `q` is empty, cursor Load More, empty/error states).
  - Create `apps/web/src/app/search/page.tsx` (authenticated SSR via `requirePageSession('/search')`, `noindex, nofollow`, server-hydrated initial search or Discover People results inside `<AppShell>`).

- [x] **Task 6: Live PostgreSQL + Redis integration tests & React Testing Library component tests**
  - Create `apps/web/src/__tests__/search-discovery.integration.test.ts` testing `pg_trgm` user search ranking & `@username`, strict `PUBLIC`-only post search non-leakage (even for friends & authors), `%`/`_`/`\` LIKE escaping, multi-page keyset cursor pagination, Discover People exclusions & independent follows, constant batched query counts, and Redis rate limiting.
  - Create `apps/web/src/components/search/__tests__/search-discovery-ui.test.tsx` testing `SearchView`, `DiscoverPeopleWidget`, and `AppShell` header search submission.

- [x] **Task 7: Multi-viewport Playwright E2E tests & full verification pass**
  - Create `apps/web/e2e/search-discovery.spec.ts` covering desktop (`1280×720`) and mobile (`375×812`) flows: header search input, Users tab search & inline Add Friend/Follow (verifying zero email leak), Posts tab search (verifying `PUBLIC` only, zero `FRIENDS`/`ONLY_ME` leak), Discover People sidebar widget & `/search` directory actions + reload persistence, unauthenticated `/search` redirect, and zero horizontal overflow.
  - Run `atool verify P3-S4 --json`, `pnpm web:test:integration`, and `pnpm test:e2e`, resolving any issues cleanly before handing off to `/agentic-verify P3-S4`.
