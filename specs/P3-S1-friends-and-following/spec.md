---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T05:05:45Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P3-S1 — Separate Friends & Following Systems

## 1. Traceability
- **Roadmap Phase:** `PHASE-3` (*Social Graph, Posts, Newsfeed & Discovery*)
- **Specification ID:** `P3-S1` (`friends-and-following`)
- **Depends On:** `P2-S4` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.4 (User Profiles — social counts and managing social connections on `/u/[username]`)
  - `docs/context/project-context.md` Section 4.5 (Friends & Following System — strictly separate mutual friendships vs one-way follows, canonical pair uniqueness, atomic reciprocal auto-accept, zero cross-coupling)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (CSRF, session guards, Redis rate limiting on friend requests, cursor-based pagination, zero N+1 queries)
  - `docs/database/architecture.md` Section 2.4 (`friendships` and `follows`), Section 2.7 (`cache:profile:<username>`, `rl:friend:requests:*`), Section 4.1 (social graph DB constraints), and Section 5.1 (social graph indexes)
  - `.agentic/memory/decisions.md` `ADR-004`, `ADR-005`, `ADR-007`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P3-S1`)

## 2. Objective & Scope

### Objective
Deliver the strictly independent **Friends** (mutual, symmetric with request/accept/reject/cancel/unfriend and atomic reciprocal auto-accept) and **Following** (one-way, asymmetric follow/unfollow) domain services, cursor-paginated REST APIs, profile relationship controls on `/u/[username]`, and the dedicated `/friends` social hub—with zero cross-coupling between `friendships` and `follows`.

### In Scope
- **Shared Validation, Cursor & Rate-Limit Primitives (`packages/shared`):**
  - Reusable browser-safe keyset cursor codec (`encodeTimestampCursor` / `decodeTimestampCursor`) validating ISO-8601 timestamps + UUID tie-breakers and throwing `AppError.badRequest` on malformed cursors.
  - Zod schemas for social graph mutations & list query parameters (`socialTargetUserSchema`, `friendRequestsQuerySchema` with `direction: 'incoming' | 'outgoing'`, `socialRelationshipStateSchema`).
  - Additive `followsToggle` rate-limit policy in `RATE_LIMIT_POLICIES` (`60` / `10 min`, `failureMode: 'open'`) alongside existing `RATE_LIMIT_POLICIES.friendRequests` (`30` / `1 hr`, `failureMode: 'open'`).
- **Friendships Domain Service (`apps/web/src/lib/friendships.ts`):**
  - Canonical pair helper `canonicalUserPair(userA, userB)` enforcing `userLowId < userHighId` matching PostgreSQL `uuid` ordering.
  - `sendFriendRequest(deps, actorId, targetUserId)`:
    - Rejects self-request (`400`), checks `RATE_LIMIT_POLICIES.friendRequests` (`429`), verifies target user exists (`404`).
    - Executes concurrency-safe atomic upsert / `FOR UPDATE` resolution on `(user_low_id, user_high_id)`:
      - No existing row → creates `PENDING` request (`requester_id = actorId`, returns `action: 'REQUEST_SENT'`).
      - Existing `PENDING` row initiated by `targetUserId` → atomically promotes the same row to `status = 'ACCEPTED'`, `accepted_at = now()` (`action: 'AUTO_ACCEPTED'`, `autoAccepted: true`) with zero duplicate rows even under simultaneous `Promise.all` requests.
      - Existing `PENDING` row already initiated by `actorId` → idempotent return (`action: 'ALREADY_PENDING'`).
      - Existing `ACCEPTED` row → rejects with `409 Conflict`.
    - Invalidates Redis `cache:profile:<username>` for both users when friendship transitions to `ACCEPTED`.
    - NEVER reads or mutates `follows`.
  - `acceptFriendRequest(deps, actorId, requesterUserId)`:
    - Verifies a `PENDING` row exists for the pair (`404` if absent) and that `requester_id === requesterUserId` (`403 Forbidden` if the caller sent the request and tries to accept their own outgoing request).
    - Promotes row to `status = 'ACCEPTED'`, `accepted_at = now()`, `updated_at = now()`, and invalidates Redis `cache:profile:*` for both users.
    - NEVER reads or mutates `follows`.
  - `rejectFriendRequest(deps, actorId, requesterUserId)`:
    - Verifies a `PENDING` row exists (`404`) and `requester_id === requesterUserId` (`403` if caller is the requester), then deletes the row.
    - NEVER reads or mutates `follows`.
  - `cancelFriendRequest(deps, actorId, targetUserId)`:
    - Verifies a `PENDING` row exists (`404`) and `requester_id === actorId` (`403` if caller is the recipient rather than requester), then deletes the row.
    - NEVER reads or mutates `follows`.
  - `unfriendUser(deps, actorId, targetUserId)`:
    - Verifies an `ACCEPTED` row exists (`404` if not friends), deletes the row, and invalidates Redis `cache:profile:*` for both users.
    - NEVER reads or mutates `follows`.
  - Cursor-paginated queries (zero N+1, strictly `PUBLIC_USER_COLUMNS`):
    - `listUserFriends(db, targetUserId, { cursor, limit, viewerId })` — accepted friends ordered by `COALESCE(accepted_at, created_at) DESC, id DESC`.
    - `listPendingFriendRequests(db, userId, { direction: 'incoming' | 'outgoing', cursor, limit })` — ordered by `created_at DESC, id DESC`.
  - Reusable social-graph query helpers for downstream `P3-S2` / `P3-S3`:
    - `areAcceptedFriends(db, userA, userB): Promise<boolean>`
    - `getAcceptedFriendIds(db, userId): Promise<string[]>`
- **Follows Domain Service (`apps/web/src/lib/follows.ts`):**
  - `followUser(deps, actorId, targetUserId)`:
    - Rejects self-follow (`400`), checks `RATE_LIMIT_POLICIES.followsToggle` (`429`), verifies target user exists (`404`).
    - Performs `INSERT INTO follows ... ON CONFLICT DO NOTHING`, returns `{ following: true, created: boolean }`, and invalidates Redis `cache:profile:*` for both users when newly inserted.
    - NEVER reads or mutates `friendships`.
  - `unfollowUser(deps, actorId, targetUserId)`:
    - Rejects self-unfollow (`400`), checks `RATE_LIMIT_POLICIES.followsToggle` (`429`), deletes `(actorId, targetUserId)` from `follows`, invalidates Redis `cache:profile:*` for both users if deleted, and returns `{ following: false, removed: boolean }` idempotently.
    - NEVER reads or mutates `friendships`.
  - Cursor-paginated queries (zero N+1, strictly `PUBLIC_USER_COLUMNS`):
    - `listUserFollowers(db, targetUserId, { cursor, limit, viewerId })` — ordered by `follows.created_at DESC, follows.follower_id DESC`.
    - `listUserFollowing(db, targetUserId, { cursor, limit, viewerId })` — ordered by `follows.created_at DESC, follows.following_id DESC`.
  - Reusable downstream helper: `getFollowingIds(db, userId): Promise<string[]>`.
- **Viewer Relationship Hydration Service (`apps/web/src/lib/social-relationships.ts`):**
  - `getViewerRelationship(db, viewerId, targetUserId)` and batched `getViewerRelationshipsMap(db, viewerId, targetUserIds)` executing at most 2 indexed queries (`friendships` + `follows`) regardless of page size.
  - Returns `{ targetUserId, friendshipStatus: 'SELF' | 'NONE' | 'PENDING_OUTGOING' | 'PENDING_INCOMING' | 'FRIENDS', isFollowing: boolean, isFollowedBy: boolean }`.
- **REST API Route Handlers (`apps/web/src/app/api/`):**
  - All mutating routes enforce CSRF `assertSameOrigin`, Better Auth `requireApiSession`, Zod validation, and `Cache-Control: no-store`.
  - **Friendships APIs:**
    - `GET /api/friends` — Caller's accepted friends (cursor-paginated, `no-store`).
    - `GET /api/friends/requests` — Caller's pending requests (`?direction=incoming|outgoing`, cursor-paginated, `no-store`, strictly private to authenticated caller).
    - `POST /api/friends/requests` — Send friend request (`{ targetUserId }`, returns `201` on new request or `200` on reciprocal auto-accept / already pending, `409` if already friends).
    - `POST /api/friends/requests/[userId]/accept` — Accept incoming friend request (`200`).
    - `POST /api/friends/requests/[userId]/reject` — Reject incoming friend request (`200`).
    - `DELETE /api/friends/requests/[userId]` — Cancel outgoing friend request (`200`).
    - `DELETE /api/friends/[userId]` — Unfriend accepted friend (`200`).
  - **Follows APIs:**
    - `POST /api/follows` — Follow user (`{ targetUserId }`, `201` created / `200` already following).
    - `DELETE /api/follows/[userId]` — Unfollow user (`200`).
  - **Public Profile Social Lists & Relationship Lookup:**
    - `GET /api/users/[username]/friends` — Cursor-paginated accepted friends of `[username]` (strictly `PUBLIC_USER_COLUMNS`, optional viewer relationship metadata when authenticated).
    - `GET /api/users/[username]/followers` — Cursor-paginated followers of `[username]` (strictly `PUBLIC_USER_COLUMNS`).
    - `GET /api/users/[username]/following` — Cursor-paginated accounts followed by `[username]` (strictly `PUBLIC_USER_COLUMNS`).
    - `GET /api/social/relationship/[userId]` — Authenticated viewer's relationship snapshot with `[userId]` (`no-store`).
- **UI Integration (Mobile-First & Desktop, Light & Dark Modes):**
  - **Profile Relationship Controls on `/u/[username]` (`ProfileView` + `ProfileRelationshipActions`):**
    - Authenticated visitors viewing another user's profile see two clearly distinct, independent action controls:
      1. **Friendship control:** `"Add Friend"` (`NONE`), `"Cancel Request"` (`PENDING_OUTGOING`), `"Accept"` + `"Reject"` (`PENDING_INCOMING`), or `"Friends"` menu/button with `"Unfriend"` confirmation dialog (`FRIENDS`).
      2. **Following control:** Independent `"Follow"` / `"Following"` toggle button (with clear label & visual state).
    - Mutating friendship or follow updates both the button state and displayed profile counts (`Friends`, `Followers`, `Following`) smoothly without cross-toggling the other control.
    - Clicking the `Friends`, `Followers`, or `Following` count stat buttons on `/u/[username]` opens an accessible `<Dialog>` displaying the cursor-paginated list of public user cards with links to `/u/[username]` and (when authenticated) independent inline relationship actions.
  - **Dedicated `/friends` Page (`apps/web/src/app/friends/page.tsx` + `FriendsHub`):**
    - Guarded by `requirePageSession('/friends')`, `robots: { index: false, follow: false }`, rendered inside `<AppShell>`.
    - Responsive mobile & desktop tabs (`?tab=friends|incoming|outgoing|followers|following`):
      - **Friends** (with unfriend confirmation & independent Follow/Following toggle)
      - **Requests** / **Incoming** (with pending count badge, Accept & Reject actions)
      - **Sent** / **Outgoing** (with Cancel Request action)
      - **Followers** (with independent Follow/Following & friendship actions)
      - **Following** (with Unfollow & independent friendship actions)
    - Cursor-based `"Load more"` pagination, loading `<Skeleton />`, and clean `<EmptyState />` states.
    - Flip `prefetch: true` for `/friends` in `apps/web/src/components/layout/nav-items.ts`.
- **Automated Tests:**
  - Unit & route-handler tests (`packages/shared` cursor codec + `apps/web` social services, route handlers, CSRF/auth/rate-limit/authorization checks, and UI components).
  - Live PostgreSQL + Upstash Redis integration test suite (`apps/web/src/__tests__/social-graph.integration.test.ts`) verifying:
    - Canonical pair uniqueness and simultaneous reciprocal friend request (`Promise.all`) atomically resolving to a single `ACCEPTED` row without duplicates or errors.
    - Strict zero cross-coupling: accepting a friend request creates 0 `follows` rows; following/unfollowing creates/modifies 0 `friendships` rows; unfriending leaves existing `follows` rows intact; unfollowing leaves existing `friendships` rows intact.
    - Authorization rules: sender cannot accept/reject their own request (`403`); recipient cannot cancel sender's request (`403`); self-friend & self-follow rejected (`400`); rate limit `429` enforced on friend requests.
    - Cursor pagination across friends, incoming/outgoing requests, followers, and following without duplicates or skipped rows, and zero private field (`email`) leakage on `/api/users/[username]/{friends,followers,following}`.
    - Redis `cache:profile:<username>` invalidation after friend accept/unfriend and follow/unfollow mutations.
  - Playwright E2E test (`apps/web/e2e/friends-following.spec.ts`) across desktop & mobile viewports verifying end-to-end User A ↔ User B friend request, accept on `/friends`, independent Follow/Unfollow on `/u/[username]`, unfriend keeping follow intact, and public profile list dialog without exposing private data.

### Out of Scope
- Posts creation, post visibility filtering (`FRIENDS`/`ONLY_ME`), and profile timelines (`P3-S2`).
- Newsfeed composition (`P3-S3`).
- Search & Discover People directory (`P3-S4`).
- Real-time in-app notifications for `FRIEND_REQUEST`, `FRIEND_ACCEPT`, and `NEW_FOLLOWER` (`P5-S3` — service return contracts are kept hook-ready for `P5-S3`).
- User blocking / muting (deferred to v2 per `project-context.md` Section 3 & 4.5).
- New database migrations (all tables, constraints, and indexes already exist from `P1-S2`).

## 3. Functional Requirements

1. **Canonical Mutual Friendships & Atomic Reciprocal Auto-Accept:**
   - Every `friendships` query and mutation computes `userLowId = min(a, b)` and `userHighId = max(a, b)` using lowercase UUID lexicographical order matching PostgreSQL's `uuid` `<` operator.
   - When User A sends a friend request to User B (`POST /api/friends/requests`):
     - If `actorId === targetUserId`, reject with `400 Bad Request`.
     - Enforce `RATE_LIMIT_POLICIES.friendRequests` keyed by `actorId`.
     - If target user does not exist, return `404 Not Found`.
     - If no friendship row exists, insert `(userLowId, userHighId, requesterId: actorId, status: 'PENDING')` and return `201 Created` with `{ action: 'REQUEST_SENT', autoAccepted: false, relationship }`.
     - If a `PENDING` row already exists where `requesterId === targetUserId` (including simultaneous `Promise.all` requests between A and B), atomically update that exact row to `status = 'ACCEPTED'`, `acceptedAt = now()`, `updatedAt = now()` and return `200 OK` with `{ action: 'AUTO_ACCEPTED', autoAccepted: true, relationship }`.
     - If a `PENDING` row already exists where `requesterId === actorId`, return `200 OK` idempotently with `{ action: 'ALREADY_PENDING', autoAccepted: false, relationship }`.
     - If an `ACCEPTED` row already exists, return `409 Conflict`.

2. **Friend Request Lifecycle & Strict Role Checks:**
   - **Accept (`POST /api/friends/requests/[userId]/accept`):** Only the non-requester recipient of a `PENDING` request may accept. If `requesterId === callerId`, reject with `403 Forbidden`. If no `PENDING` request exists, return `404 Not Found`. On success, set `status = 'ACCEPTED'`, `acceptedAt = now()`, `updatedAt = now()`, invalidate `cache:profile:*` for both users, and return `200 OK`.
   - **Reject (`POST /api/friends/requests/[userId]/reject`):** Only the non-requester recipient of a `PENDING` request may reject (`403` if caller is the requester; `404` if no pending request). Deletes the `PENDING` row so either user may send a new request in the future.
   - **Cancel (`DELETE /api/friends/requests/[userId]`):** Only the `requesterId` of a `PENDING` request may cancel (`403` if caller is the recipient; `404` if no pending request). Deletes the `PENDING` row.
   - **Unfriend (`DELETE /api/friends/[userId]`):** Either member of an `ACCEPTED` friendship may unfriend (`404` if not accepted friends). Deletes the row and invalidates `cache:profile:*` for both users.

3. **Strictly Independent One-Way Following:**
   - **Follow (`POST /api/follows`):** Rejects self-follow (`400`), enforces `RATE_LIMIT_POLICIES.followsToggle`, verifies target exists (`404`), inserts `(followerId: actorId, followingId: targetUserId)` with `ON CONFLICT DO NOTHING`, invalidates `cache:profile:*` for both users if created, and returns `201 Created` (newly followed) or `200 OK` (already following) with `{ following: true, created, relationship }`.
   - **Unfollow (`DELETE /api/follows/[userId]`):** Rejects self-unfollow (`400`), enforces `RATE_LIMIT_POLICIES.followsToggle`, deletes `(followerId: actorId, followingId: targetUserId)`, invalidates `cache:profile:*` for both users if removed, and returns `200 OK` with `{ following: false, removed, relationship }`.
   - **Zero Cross-Coupling Invariant:**
     - Sending, accepting, rejecting, canceling, or unfriending MUST NEVER insert, update, or delete any row in `follows`.
     - Following or unfollowing MUST NEVER insert, update, or delete any row in `friendships`.

4. **Cursor-Paginated Lists & Privacy Boundary:**
   - All social list endpoints accept `?cursor=<opaque>&limit=<1..50>` (default `20`) and return `{ items, nextCursor }`.
   - Every user object serialized in any list MUST be selected strictly via `PUBLIC_USER_COLUMNS` (`id`, `name`, `username`, `image`, `bio`, `createdAt`)—NEVER exposing `email` or account metadata.
   - Pending friend requests (`GET /api/friends/requests`) are strictly private to the authenticated caller (`401` when unauthenticated).
   - Public profile social lists (`GET /api/users/[username]/friends|followers|following`) are accessible to both unauthenticated visitors and authenticated users, return `404` for unknown/malformed usernames, and attach viewer-relative `relationship` metadata ONLY when the caller is authenticated (via a single batched lookup, zero N+1).

5. **UI/UX, Accessibility & Responsive Requirements:**
   - All interactive controls on `/u/[username]` and `/friends` meet mobile touch-target guidelines (`min-h-11`, `>= 44×44px`), support full keyboard navigation, and render cleanly in both Light and Dark themes without horizontal overflow at `390×844` (mobile) and `1280×800` (desktop).
   - Destructive actions (`Unfriend`) require a lightweight confirmation `<Dialog>` to prevent accidental unfriending; optimistic or pending loading states prevent duplicate clicks and display clear sanitized inline errors if an API request fails.

## 4. Data & Interface Contracts

### Database Entities (No New Migrations)
Uses existing tables, constraints, and indexes from `packages/db/src/schema/social.ts` (`P1-S2`):
- `friendships`: `(id, user_low_id, user_high_id, requester_id, status, created_at, accepted_at, updated_at)` with `CHECK (user_low_id < user_high_id)`, `CHECK (requester_id IN (user_low_id, user_high_id))`, `UNIQUE (user_low_id, user_high_id)`.
- `follows`: `(follower_id, following_id, created_at)` with PK `(follower_id, following_id)` and `CHECK (follower_id <> following_id)`.

### Core JSON Contracts
- **Public Social User Card (`SocialUserSummary`):**
  ```json
  {
    "id": "019...",
    "name": "Alice Rivera",
    "username": "alice_dev",
    "image": "https://res.cloudinary.com/...",
    "bio": "Full-stack engineer",
    "createdAt": "2026-12-01T00:00:00.000Z"
  }
  ```
- **Relationship Snapshot (`ViewerRelationship`):**
  ```json
  {
    "targetUserId": "019...",
    "friendshipStatus": "NONE | PENDING_OUTGOING | PENDING_INCOMING | FRIENDS | SELF",
    "isFollowing": false,
    "isFollowedBy": true
  }
  ```
- **Paginated List Response:**
  ```json
  {
    "items": [
      {
        "user": { "...SocialUserSummary" },
        "connectedAt": "2026-12-02T05:00:00.000Z",
        "relationship": { "...ViewerRelationship (present when authenticated)" }
      }
    ],
    "nextCursor": "<base64url-cursor | null>"
  }
  ```

### HTTP Endpoints Summary
| Method & Path | Auth | CSRF | Rate Limit | Response |
|---|---|---|---|---|
| `GET /api/friends` | Required | No | — | `200` `{ items, nextCursor }` (`no-store`) |
| `GET /api/friends/requests?direction=incoming\|outgoing` | Required | No | — | `200` `{ items, nextCursor, counts: { incoming, outgoing } }` (`no-store`) |
| `POST /api/friends/requests` | Required | Yes | `friendRequests` | `201` / `200` `{ action, autoAccepted, relationship }` |
| `POST /api/friends/requests/[userId]/accept` | Required | Yes | — | `200` `{ relationship }` |
| `POST /api/friends/requests/[userId]/reject` | Required | Yes | — | `200` `{ relationship }` |
| `DELETE /api/friends/requests/[userId]` | Required | Yes | — | `200` `{ relationship }` |
| `DELETE /api/friends/[userId]` | Required | Yes | — | `200` `{ relationship }` |
| `POST /api/follows` | Required | Yes | `followsToggle` | `201` / `200` `{ following: true, created, relationship }` |
| `DELETE /api/follows/[userId]` | Required | Yes | `followsToggle` | `200` `{ following: false, removed, relationship }` |
| `GET /api/users/[username]/friends` | Optional | No | — | `200` `{ items, nextCursor }` (`404` unknown user) |
| `GET /api/users/[username]/followers` | Optional | No | — | `200` `{ items, nextCursor }` (`404` unknown user) |
| `GET /api/users/[username]/following` | Optional | No | — | `200` `{ items, nextCursor }` (`404` unknown user) |
| `GET /api/social/relationship/[userId]` | Required | No | — | `200` `{ relationship }` (`no-store`) |

## 5. Edge Cases, Error Handling & Security
- **Simultaneous Reciprocal Friend Requests:** Handled atomically in PostgreSQL (`INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` promotion within a transaction, with single retry if a concurrent inserter rolled back) so `Promise.all([send(A, B), send(B, A)])` ALWAYS yields exactly 1 `ACCEPTED` row with `accepted_at IS NOT NULL` and zero unhandled constraint errors.
- **Self-Targeting:** Sending a friend request to self, accepting/rejecting/canceling/unfriending self, or following/unfollowing self is rejected immediately with `400 Bad Request` before mutating DB state.
- **Role Confusion & IDOR Protection:** A sender trying to hit `POST /api/friends/requests/[recipientId]/accept` or `/reject` receives `403 Forbidden`; a recipient trying to hit `DELETE /api/friends/requests/[senderId]` receives `403 Forbidden`; all `[userId]` route params are validated as UUIDs (`400` if malformed).
- **CSRF & Origin Enforcement:** Every `POST`/`DELETE` endpoint verifies `assertSameOrigin(request)` (`403` on cross-origin requests) before reading session or touching DB.
- **Private Data Isolation:** Public `/api/users/[username]/{friends,followers,following}` routes never select or serialize `email`, `accounts`, or pending friend requests; unauthenticated requests to `/api/friends`, `/api/friends/requests`, or `/api/social/relationship/[userId]` return `401 Unauthorized`; unauthenticated visits to `/friends` redirect cleanly to `/auth/sign-in?callbackUrl=%2Ffriends`.
- **Rate Limiting & Sanitized Errors:** `RATE_LIMIT_POLICIES.friendRequests` (`30/hr`) and `followsToggle` (`60/10m`) return `429 Too Many Requests` with `Retry-After` and `X-RateLimit-*` headers via `createRateLimitResponse`; all errors pass through `handleApiError` with zero raw SQL or stack trace leakage.
- **Stale Profile Counts Prevention:** Profile cache keys (`cache:profile:<username>`) for both actor and target are invalidated best-effort after any friendship accept/auto-accept/unfriend or follow/unfollow write.

## 6. Acceptance Criteria
- [ ] **AC-1 (Strict Zero Cross-Coupling — Accept Friend):** Accepting a friend request (or reciprocal auto-accept) transitions the pair to `ACCEPTED` in `friendships` without creating, modifying, or deleting any rows in `follows`.
- [ ] **AC-2 (Strict Zero Cross-Coupling — Unfollow & Unfriend):** Unfollowing a friend deletes only the `follows` row and leaves the `ACCEPTED` `friendships` row intact; unfriending deletes only the `friendships` row and leaves any `follows` rows intact.
- [ ] **AC-3 (Canonical Pair & Atomic Reciprocal Auto-Accept):** Simultaneous reciprocal friend requests between User A and User B atomically resolve into a single `ACCEPTED` `friendships` row (`user_low_id < user_high_id`, `accepted_at IS NOT NULL`) with zero duplicate rows and zero race-condition failures.
- [ ] **AC-4 (Authorization, Validation & Rate Limiting):** Self-friend/self-follow return `400`; unauthenticated requests to private social APIs return `401` and `/friends` redirects to `/auth/sign-in`; cross-origin mutations return `403`; requesters cannot accept/reject their own outgoing requests (`403`) and recipients cannot cancel outgoing requests (`403`); exceeding the friend-request rate limit returns `429` with `Retry-After`.
- [ ] **AC-5 (Cursor Pagination & Safe Public Lists):** Friends, incoming/outgoing requests, followers, and following endpoints paginate accurately via keyset cursors with zero duplicate or skipped items, and public `/api/users/[username]/{friends,followers,following}` responses never expose private fields such as `email`.
- [ ] **AC-6 (Profile Controls, `/friends` Hub & Cache Freshness):** `/u/[username]` displays independent Friend and Follow controls plus interactive Friends/Followers/Following lists; `/friends` renders responsive mobile & desktop tabs (Friends, Incoming Requests, Sent Requests, Followers, Following) in Light & Dark modes with `>= 44×44px` touch targets and zero horizontal overflow; profile social counts stay fresh via `cache:profile:<username>` invalidation.
- [ ] **AC-7 (Automated Verification):** Unit, component, live PostgreSQL + Redis integration tests, Playwright desktop + mobile E2E tests, lint, typecheck, and production build all pass cleanly.
