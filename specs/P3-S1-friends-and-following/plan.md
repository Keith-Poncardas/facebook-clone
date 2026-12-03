# Implementation Plan: P3-S1 — Separate Friends & Following Systems

## 1. Technical Approach

### Architectural Boundaries & Reuse
- **Browser-Safe Shared Primitives (`@repo/shared`):**
  - Add a pure TypeScript, browser-safe base64url keyset cursor codec (`encodeTimestampCursor` / `decodeTimestampCursor`) in `packages/shared/src/cursor.ts` using `TextEncoder`/`TextDecoder` + Zod validation (`t`: ISO-8601 date, `i`: UUID) so it works identically in Edge/Node/browser and throws `AppError.badRequest` on tampered/malformed cursors.
  - Add social graph Zod schemas & literal constants in `packages/shared/src/schemas/social.ts` (`SOCIAL_FRIENDSHIP_STATES`, `FRIEND_REQUEST_DIRECTIONS`, `socialTargetUserSchema`, `friendRequestsQuerySchema`, `viewerRelationshipSchema`).
  - Add `RATE_LIMIT_POLICIES.followsToggle` (`60` per `10 min`, `failureMode: 'open'`) alongside existing `RATE_LIMIT_POLICIES.friendRequests` (`30` per `1 hr`, `failureMode: 'open'`) in `packages/shared/src/server/rate-limiter.ts`.
- **Strict Separation of Concerns in `apps/web/src/lib/`:**
  - `social-relationships.ts`: Pure read-only relationship hydration & canonical pair ordering (`canonicalUserPair`, `getViewerRelationship`, batched `getViewerRelationshipsMap`, plus `areAcceptedFriends`, `getAcceptedFriendIds`, `getFollowingIds` ready for `P3-S2`/`P3-S3`). Batch hydration uses at most 2 indexed queries regardless of page size (zero N+1).
  - `friendships.ts`: Exclusive write owner of `friendships` (NEVER imports or mutates `follows`). Implements concurrency-safe `sendFriendRequest` using PostgreSQL `INSERT ... ON CONFLICT (user_low_id, user_high_id) DO NOTHING RETURNING *` followed by `SELECT ... FOR UPDATE` promotion inside a transaction when a conflict occurs (atomically turning reciprocal pending requests into `ACCEPTED` with zero duplicate rows or race errors, with single retry if a concurrent inserter aborts). Also implements `acceptFriendRequest`, `rejectFriendRequest`, `cancelFriendRequest`, `unfriendUser`, `listUserFriends`, and `listPendingFriendRequests`.
  - `follows.ts`: Exclusive write owner of `follows` (NEVER imports or mutates `friendships`). Implements idempotent `followUser` (`INSERT ... ON CONFLICT DO NOTHING`), `unfollowUser`, `listUserFollowers`, and `listUserFollowing`.
  - **Cache Consistency:** Both `friendships.ts` (on `AUTO_ACCEPTED`, `accept`, `unfriend`) and `follows.ts` (on newly created `follow` or removed `unfollow`) invalidate Redis `cache:profile:<username>` for both actor and target via `invalidateProfileCache` from `apps/web/src/lib/session-cache.ts`.
  - **Safe Public Projection Everywhere:** All user cards returned by friends/requests/followers/following list queries select strictly `PUBLIC_USER_COLUMNS` from `@repo/db` (`id`, `name`, `username`, `image`, `bio`, `createdAt`)—never querying or exposing `email` or account metadata.
- **Testable Route Handler Factories (`apps/web/src/lib/social-route-handlers.ts`):**
  - Follow the established `account-route-handlers.ts` factory pattern with injectable dependencies (`assertOrigin`, `requireSession`, `getOptionalSession`, domain services) so unit tests verify CSRF (`403`), auth (`401`), malformed UUID/JSON/cursor (`400`), role violations (`403`), rate limits (`429` + `Retry-After`), and success payloads cleanly without spinning up Next.js.
  - All mutating routes (`POST`/`DELETE`) and private list routes (`GET /api/friends`, `GET /api/friends/requests`, `GET /api/social/relationship/[userId]`) return `Cache-Control: no-store`.
  - Public list routes (`GET /api/users/[username]/{friends,followers,following}`) return `Cache-Control: no-store` when authenticated (because viewer-relative `relationship` metadata is attached) and `public, max-age=15, stale-while-revalidate=30` when unauthenticated.
- **UI Architecture & Accessibility (Tailwind CSS v4 + `shadcn/ui`, Light & Dark OKLCH Tokens):**
  - `components/social/relationship-actions.tsx`: Two visually distinct, independent control clusters:
    1. **Friendship Control:** `"Add Friend"` (`NONE`), `"Cancel Request"` (`PENDING_OUTGOING`), `"Accept"` + `"Reject"` (`PENDING_INCOMING`), or `"Friends"` dropdown/action with an accessible `"Unfriend"` confirmation `<Dialog>` (`FRIENDS`).
    2. **Follow Control:** Independent `"Follow"` / `"Following"` toggle button (explicitly never toggled by friendship actions and vice versa).
  - `components/social/social-user-row.tsx`: Compact mobile-first & desktop user card linking to `/u/[username]` with `<Avatar>`, name, `@username`, optional bio preview, and inline `<RelationshipActions />`.
  - `components/social/profile-social-panel.tsx`: Client wrapper integrated into `ProfileView` rendering the profile header's relationship actions, interactive `Friends` / `Followers` / `Following` count cards (updating locally when the viewer mutates their own relationship with the profile owner), and an accessible `<Dialog>` displaying cursor-paginated `/api/users/[username]/{friends,followers,following}` lists.
  - `components/social/friends-hub.tsx` + `app/friends/page.tsx`: Protected `/friends` hub (`requirePageSession('/friends')`, `robots: { index: false, follow: false }`, inside `<AppShell>`) with 5 tabs (`Friends`, `Requests` with live incoming count badge, `Sent`, `Followers`, `Following`), `?tab=` URL sync, cursor `"Load more"`, `<Skeleton />`, and `<EmptyState />`.
  - All interactive controls maintain `min-h-11` (`>= 44×44px` touch targets), keyboard focus rings, ARIA labels, and zero horizontal overflow on mobile (`390×844`) and desktop (`1280×800`).

## 2. Planned File Changes

### Create
- `packages/shared/src/cursor.ts` — Browser-safe base64url keyset cursor encoder/decoder with Zod validation.
- `packages/shared/src/schemas/social.ts` — Social graph constants & Zod validation schemas.
- `packages/shared/src/__tests__/cursor-social.test.ts` — Unit tests for cursor codec, malformed cursor rejection, and social Zod schemas.
- `apps/web/src/lib/social-relationships.ts` — Canonical pair helper, `SocialUserSummary`/`ViewerRelationship` types, single & batched viewer relationship hydration, and downstream `areAcceptedFriends` / `getAcceptedFriendIds` / `getFollowingIds` helpers.
- `apps/web/src/lib/friendships.ts` — Mutual friendship mutations (atomic reciprocal auto-accept, accept, reject, cancel, unfriend) and cursor-paginated friends & pending request queries.
- `apps/web/src/lib/follows.ts` — Independent one-way follow/unfollow mutations and cursor-paginated followers & following queries.
- `apps/web/src/lib/social-route-handlers.ts` — Dependency-injectable Route Handler factories for all `P3-S1` endpoints.
- `apps/web/src/app/api/friends/route.ts` — `GET /api/friends`.
- `apps/web/src/app/api/friends/requests/route.ts` — `GET` & `POST /api/friends/requests`.
- `apps/web/src/app/api/friends/requests/[userId]/route.ts` — `DELETE /api/friends/requests/[userId]` (cancel outgoing).
- `apps/web/src/app/api/friends/requests/[userId]/accept/route.ts` — `POST /api/friends/requests/[userId]/accept`.
- `apps/web/src/app/api/friends/requests/[userId]/reject/route.ts` — `POST /api/friends/requests/[userId]/reject`.
- `apps/web/src/app/api/friends/[userId]/route.ts` — `DELETE /api/friends/[userId]` (unfriend).
- `apps/web/src/app/api/follows/route.ts` — `POST /api/follows`.
- `apps/web/src/app/api/follows/[userId]/route.ts` — `DELETE /api/follows/[userId]`.
- `apps/web/src/app/api/users/[username]/friends/route.ts` — `GET /api/users/[username]/friends`.
- `apps/web/src/app/api/users/[username]/followers/route.ts` — `GET /api/users/[username]/followers`.
- `apps/web/src/app/api/users/[username]/following/route.ts` — `GET /api/users/[username]/following`.
- `apps/web/src/app/api/social/relationship/[userId]/route.ts` — `GET /api/social/relationship/[userId]`.
- `apps/web/src/components/social/relationship-actions.tsx` — Independent Friend & Follow controls with Unfriend confirmation `<Dialog>`.
- `apps/web/src/components/social/social-user-row.tsx` — Reusable public user row card with inline relationship controls.
- `apps/web/src/components/social/profile-social-panel.tsx` — Profile action buttons, live social count triggers, and cursor-paginated Friends/Followers/Following `<Dialog>`.
- `apps/web/src/components/social/friends-hub.tsx` — Interactive 5-tab `/friends` hub with URL query sync and `"Load more"` pagination.
- `apps/web/src/app/friends/page.tsx` — Protected `/friends` Server Component page (`noindex, nofollow`).
- `apps/web/src/__tests__/social-route-handlers.test.ts` — Unit tests (`// @vitest-environment node`) for canonical pair ordering, route handler CSRF/auth/validation/error/rate-limit paths.
- `apps/web/src/__tests__/social-ui.test.tsx` — React Testing Library component tests for `<RelationshipActions />` (zero cross-coupling, Unfriend dialog) and `<FriendsHub />` tab switching & actions.
- `apps/web/src/__tests__/social-graph.integration.test.ts` — Live PostgreSQL + Upstash Redis integration test suite for concurrency, zero cross-coupling, role guards, rate limiting, cursor pagination, privacy boundaries, and profile cache invalidation.
- `apps/web/e2e/friends-following.spec.ts` — Multi-viewport (desktop + mobile) Playwright E2E test covering friend request, accept on `/friends`, independent Follow/Unfollow on `/u/[username]`, unfriend keeping follow intact, and public profile list dialog.

### Modify
- `packages/shared/src/schemas/index.ts` — Export `./social.js`.
- `packages/shared/src/index.ts` — Export cursor codec (`encodeTimestampCursor`, `decodeTimestampCursor`, `TimestampCursorPayload`).
- `packages/shared/src/server/rate-limiter.ts` — Add `followsToggle` policy to `RATE_LIMIT_POLICIES`.
- `apps/web/src/components/profile/profile-view.tsx` — Integrate `initialRelationship` and `<ProfileSocialPanel />` while preserving strict safe public rendering.
- `apps/web/src/app/u/[username]/page.tsx` — Load `initialRelationship` on the server for authenticated non-owner viewers and pass to `<ProfileView />`.
- `apps/web/src/components/layout/nav-items.ts` — Enable `prefetch: true` on `/friends`.

## 3. Data & Migration Plan
None — all required tables (`friendships`, `follows`), enums (`friendship_status`), check constraints (`friendships_canonical_pair_check`, `friendships_requester_member_check`, `follows_no_self_follow_check`), unique indexes (`friendships_pair_uidx`), and lookup indexes (`friendships_low_status_idx`, `friendships_high_status_idx`, `friendships_requester_status_idx`, `follows_following_created_idx`) are already deployed from `P1-S2`.

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Coverage |
|---|---|
| **AC-1 (Zero Cross-Coupling — Accept Friend)** | `social-graph.integration.test.ts`: Assert `SELECT count(*) FROM follows` remains `0` after `sendFriendRequest` + `acceptFriendRequest` and after reciprocal `AUTO_ACCEPTED`. |
| **AC-2 (Zero Cross-Coupling — Unfollow & Unfriend)** | `social-graph.integration.test.ts` & `friends-following.spec.ts`: Follow + befriend the same pair → unfollow and assert `friendships` row stays `ACCEPTED`; re-follow → unfriend and assert `follows` row remains intact. |
| **AC-3 (Canonical Pair & Atomic Reciprocal Auto-Accept)** | `social-route-handlers.test.ts` (unit test `canonicalUserPair`) + `social-graph.integration.test.ts`: Execute `Promise.all([sendFriendRequest(A, B), sendFriendRequest(B, A)])` against live PostgreSQL and verify 1 row with `userLowId < userHighId`, `status = 'ACCEPTED'`, `acceptedAt IS NOT NULL`, and zero errors. |
| **AC-4 (Auth, Role Guards, CSRF & Rate Limit)** | `social-route-handlers.test.ts` (CSRF `403`, auth `401`, invalid UUID/JSON `400`, rate-limit `429` + `Retry-After`) + `social-graph.integration.test.ts` (self-friend `400`, self-follow `400`, sender accept/reject `403`, recipient cancel `403`, live Redis `friendRequests` `429`) + `friends-following.spec.ts` (unauthenticated `/friends` redirects to `/auth/sign-in`). |
| **AC-5 (Cursor Pagination & Safe Public Lists)** | `cursor-social.test.ts` (cursor codec + malformed cursor `400`) + `social-graph.integration.test.ts`: Paginate `limit=2` across 5 users for friends, incoming/outgoing requests, followers, and following asserting exact order, zero duplicates/skips, and absence of `email`/private keys in `/api/users/[username]/{friends,followers,following}` responses. |
| **AC-6 (Profile Controls, `/friends` Hub & Cache Freshness)** | `social-ui.test.tsx` (independent Friend/Follow button states, Unfriend dialog, `/friends` tabs) + `social-graph.integration.test.ts` (Redis `cache:profile:<username>` invalidated on accept/unfriend/follow/unfollow) + `friends-following.spec.ts` (desktop `1280×800` & mobile `390×844`, Light & Dark overflow/touch checks). |
| **AC-7 (Automated Verification)** | Fresh run of `atool verify P3-S1 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm web:test:integration`, and `pnpm test:e2e`. |
