# Implementation Plan: P5-S1 — Node.js + Socket.IO Realtime Service, Auth Tokens & Redis Pub/Sub Bridge

## 1. Technical Approach

### Architecture & Module Boundaries
1. **Shared Browser-Safe Realtime Contracts (`@repo/shared`):**
   - Extend `packages/shared/src/redis-keys.ts` with `SOCKET_ROOMS.presence(userId)` (`presence:<userId>`).
   - Extend `packages/shared/src/realtime.ts` with canonical `SOCKET_EVENTS` constants (Client → Server and Server → Client), Zod schemas for every socket payload (`conversationRoomActionSchema`, `typingClientEventSchema`, `presenceQuerySchema`, `presenceSubscriptionSchema`, `realtimeMessageUnreadEventSchema`, `realtimeDisconnectedEventSchema`, `socketAckSchema`), and an optional `sessionId?: uuid` field on `realtimeDisconnectEventSchema` (100% backward-compatible with `apps/web/src/lib/account-deletion.ts`).
   - Re-export all new constants, schemas, and types from `packages/shared/src/index.ts`.

2. **Server-Only Token Signing & Verification (`@repo/shared/server`):**
   - Create `packages/shared/src/server/realtime-token.ts` using native `node:crypto` (`createHmac('sha256', ...)`, `timingSafeEqual`) with zero external JWT dependencies:
     - `signRealtimeToken({ userId, sessionId }, secret, options?)` produces a compact 3-part HS256 base64url token (`<header>.<payload>.<sig>`) with `iss: 'socialbook-web'`, `aud: 'socialbook-realtime'`, `sub: userId`, `sid: sessionId`, `iat`, `exp` (`ttlSeconds` defaulting to and capped at `LIMITS.REALTIME_TOKEN_TTL_SECONDS = 60`).
     - `verifyRealtimeToken(token, secret, options?)` enforces byte-length cap (`<= 1024`), exact 3-segment structure, `timingSafeEqual` HMAC check, strict header pinning (`alg === 'HS256'`, `typ === 'JWT'`), Zod claim validation, expiry check (`nowSeconds < exp`), future clock-skew guard (`iat <= nowSeconds + 5`), and max-TTL guard (`exp - iat <= LIMITS.REALTIME_TOKEN_TTL_SECONDS + 5`). Returns a discriminated union `{ valid: true, claims } | { valid: false, reason }` without throwing.
     - `parseRealtimeTokenEnv` / `getRealtimeTokenEnv` validate `REALTIME_TOKEN_SECRET` (trimmed string, `min(32)`) via `formatZodEnvError` without ever echoing the secret.
   - Re-export from `packages/shared/src/server/index.ts`.

3. **Web App Token Endpoint, Publisher Helper & Logout Disconnect (`apps/web`):**
   - `apps/web/src/lib/realtime-token-route.ts` + `apps/web/src/app/api/realtime/token/route.ts`:
     - Pure testable `createRealtimeTokenPostHandler(deps)` enforcing: `assertSameOrigin(request)` → `requireApiSession(request.headers)` → `checkRateLimit(redis, RATE_LIMIT_POLICIES.realtimeToken, session.user.id)` (`30 / 60s`, fail-closed) → `signRealtimeToken({ userId, sessionId }, secret)` → `200 OK` JSON `{ token, expiresAt, ttlSeconds, userId }` with `Cache-Control: no-store` and `X-RateLimit-*` headers.
   - `apps/web/src/lib/realtime-publisher.ts`:
     - Thin best-effort server helper (`publishMessageEvent`, `publishNotificationEvent`, `publishEvictEvent`, `publishDisconnectEvent`) wrapping `publishRealtimeEvent` from `@repo/shared/server` with structured non-throwing error logging so `P5-S2` and `P5-S3` have a single ergonomic publish API.
   - `apps/web/src/lib/auth-route-handler.ts`:
     - On `POST /api/auth/sign-out`, read the active session before delegating to Better Auth (`readSessionFromHeaders`), and after a `2xx` sign-out response publish `rt:control:disconnect` (`{ userId, sessionId, reason: 'session_revoked' }`) best-effort via `publishRealtimeEvent` so logged-out sockets are severed immediately without blocking sign-out if Redis is unreachable.

4. **Standalone Node.js + Socket.IO Realtime Service (`apps/realtime`):**
   - **Dependencies:** Add `socket.io`, `@repo/db` (`workspace:*`), and `dotenv` to `dependencies`; add `socket.io-client` to `devDependencies`.
   - **Environment (`apps/realtime/src/env.ts`):**
     - Validate `NODE_ENV`, `REALTIME_PORT` (`1..65535`, default `4000`), `REALTIME_CORS_ORIGIN` (single or comma-separated valid `http(s)` origins normalized to exact `URL.origin` values, explicitly rejecting `*` and malformed URLs), `REALTIME_TOKEN_SECRET` (`min(32)`), `REDIS_URL` (`redis://` or `rediss://`), and `DATABASE_URL` (`postgres://` or `postgresql://`).
   - **Modular Internals under `apps/realtime/src/`:**
     - `membership.ts`: Read-only PostgreSQL membership check `createDbMembershipVerifier(db)` running `SELECT 1 FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2 LIMIT 1` via Drizzle ORM.
     - `presence.ts`: Redis Set presence manager (`PresenceStore`) operating strictly on `presence:user:<userId>` with `REDIS_TTLS.PRESENCE_SECONDS = 60` (`SADD` + `EXPIRE` on connect/heartbeat, `SREM` + `SCARD` + conditional `DEL` on disconnect, pipelined `SCARD` on `presence:query`) — zero PostgreSQL imports or calls.
     - `pubsub-bridge.ts`: Subscribes a dedicated Redis subscriber (`createRedisSubscriber`) to all 4 canonical channels via `subscribeRealtimeEvent`:
       - `rt:events:message` → emits `message:new` to `conv:<id>` and `message:unread` to `user:<recipientId>` for each recipient !== `senderId`.
       - `rt:events:notification` → emits `notification:new` to `user:<recipientId>`.
       - `rt:control:evict` → fetches sockets in `user:<userId>`, clears active typing for `conv:<id>`, calls `socket.leave('conv:<id>')`, removes from `joinedConversations`, emits `conversation:evicted`.
       - `rt:control:disconnect` → fetches sockets in `user:<userId>` (optionally filtered by `sessionId`), emits `realtime:disconnected`, calls `socket.disconnect(true)`.
     - `server.ts`: Preserves `createHealthServer()` and adds `createRealtimeServer(options)` attaching `SocketIOServer` onto the HTTP server with strict origin CORS (`credentials: false`, `maxHttpBufferSize: 16_384`), handshake auth middleware (`verifyRealtimeToken`), room join/leave handlers, in-room typing handlers (auto-cleared on leave/evict/disconnect), presence handlers (max 200 watched users per socket), Pub/Sub bridge wiring, and an idempotent `close()` method for graceful shutdown.
     - `index.ts`: Loads root/local `.env` non-overriding via `dotenv`, validates env, initializes DB pool + Redis command client + dedicated Redis subscriber + realtime server, listens on `REALTIME_PORT`, and handles `SIGINT`/`SIGTERM` cleanly.

5. **Client `RealtimeProvider` & `useRealtime` Hook (`apps/web`):**
   - Add `socket.io-client` to `apps/web/package.json`.
   - Create `apps/web/src/components/realtime/realtime-provider.tsx`:
     - Mounted inside `AppShell` (`apps/web/src/components/layout/app-shell.tsx`) wrapping children with `userId={user.id}` and `realtimeUrl={process.env.NEXT_PUBLIC_REALTIME_URL}`.
     - Accepts an optional `socketFactory` / `tokenFetcher` prop (for clean deterministic unit tests without network sockets).
     - Uses Socket.IO `auth: (cb) => ...` to fetch fresh 60s tokens from `POST /api/realtime/token` on every connect and reconnect.
     - Sends `presence:heartbeat` every `25_000ms` while connected; re-joins tracked conversation rooms after automatic reconnects; removes evicted rooms on `conversation:evicted`; disables reconnect and closes socket on `401` token fetch or `realtime:disconnected`.
     - Degrades silently (`status: 'idle'` / `'disconnected'`) if `NEXT_PUBLIC_REALTIME_URL` is blank/unset or server is offline.
     - Exports `useRealtime()` hook with typed event subscription helpers returning cleanup functions.

## 2. Planned File Changes

### Create
- `packages/shared/src/server/realtime-token.ts` — HS256 compact signed realtime token sign/verify helpers and `REALTIME_TOKEN_SECRET` Zod env validation.
- `packages/shared/src/__tests__/realtime-token.test.ts` — Unit tests for token signing, constant-time verification, expiration, tampering, algorithm pinning, TTL cap, and env validation.
- `apps/web/src/lib/realtime-token-route.ts` — Testable `POST /api/realtime/token` handler factory (CSRF + session + fail-closed rate limit + token signing).
- `apps/web/src/app/api/realtime/token/route.ts` — Next.js Route Handler wiring `POST /api/realtime/token` (`dynamic = 'force-dynamic'`).
- `apps/web/src/lib/realtime-publisher.ts` — Typed server-side Redis Pub/Sub publisher helpers with best-effort structured logging.
- `apps/web/src/components/realtime/realtime-provider.tsx` — Client `RealtimeProvider` & `useRealtime()` hook managing Socket.IO lifecycle, dynamic token refresh, presence heartbeats, room re-joins, and graceful degradation.
- `apps/web/src/lib/__tests__/realtime-token-route.test.ts` — Unit tests for `POST /api/realtime/token` (200, 401, 403 CSRF, 429 rate limit, 503 fail-closed Redis error, `Cache-Control: no-store`).
- `apps/web/src/components/realtime/__tests__/realtime-provider.test.tsx` — React Testing Library tests for `RealtimeProvider` (dynamic token refresh on connect/reconnect, 25s heartbeat, stop on 401 & `realtime:disconnected`, room re-join, eviction cleanup, silent degradation when URL unset).
- `apps/realtime/src/membership.ts` — Read-only Drizzle `conversation_participants` membership verifier.
- `apps/realtime/src/presence.ts` — Redis Set `presence:user:<userId>` manager (`60s` TTL, multi-tab transitions, batch query).
- `apps/realtime/src/pubsub-bridge.ts` — Dedicated Redis Pub/Sub bridge handling `rt:events:message`, `rt:events:notification`, `rt:control:evict`, and `rt:control:disconnect`.
- `apps/realtime/vitest.integration.config.ts` — Separate Vitest integration test config for live Redis + PostgreSQL realtime tests.
- `apps/realtime/src/__tests__/realtime-server.test.ts` — Loopback Socket.IO unit/component integration tests (token auth rejection, CORS enforcement, `conversation:join` authz, Pub/Sub fan-out, `rt:control:evict`, `rt:control:disconnect`, presence multi-tab & query, typing start/stop & auto-clear with zero DB access).
- `apps/realtime/src/__tests__/realtime.integration.test.ts` — Live Redis Pub/Sub + real PostgreSQL (`TEST_REDIS_URL` + `TEST_DATABASE_URL`) integration tests verifying end-to-end Socket.IO delivery, Redis presence key TTL, and PostgreSQL `conversation_participants` membership enforcement.

### Modify
- `packages/shared/src/redis-keys.ts` — Add `SOCKET_ROOMS.presence(userId)`.
- `packages/shared/src/realtime.ts` — Add `SOCKET_EVENTS`, client/server socket Zod payload schemas, and optional `sessionId` on `realtimeDisconnectEventSchema`.
- `packages/shared/src/index.ts` — Export new browser-safe realtime constants, schemas, and types.
- `packages/shared/src/server/index.ts` — Export realtime token helpers and env validator.
- `packages/shared/src/__tests__/realtime.test.ts` (or existing shared realtime schema tests) — Extend unit tests for new Socket.IO schemas and `realtimeDisconnectEventSchema` optional `sessionId`.
- `apps/realtime/package.json` — Add `socket.io`, `@repo/db`, `dotenv`, `socket.io-client` (dev), and `test:integration` script.
- `apps/realtime/vitest.config.ts` — Add `@repo/db` alias and exclude `*.integration.test.ts`.
- `apps/realtime/src/env.ts` — Add `REALTIME_TOKEN_SECRET`, `REDIS_URL`, `DATABASE_URL`, and multi-origin strict CORS normalization (rejecting `*`).
- `apps/realtime/src/server.ts` — Add `createRealtimeServer` attaching Socket.IO, handshake auth middleware, room/typing/presence handlers, and Pub/Sub bridge while preserving `createHealthServer`.
- `apps/realtime/src/index.ts` — Load `.env` via `dotenv`, bootstrap full `createRealtimeServer`, and wire graceful shutdown of DB/Redis/Socket.IO/HTTP.
- `apps/realtime/src/__tests__/env.test.ts` — Update and expand env validation tests for new required vars, multi-origin CORS, `*` rejection, and secret redaction.
- `apps/web/package.json` — Add `socket.io-client` dependency.
- `apps/web/src/lib/auth-route-handler.ts` — Publish best-effort `rt:control:disconnect` (`session_revoked`) when `POST /api/auth/sign-out` succeeds.
- `apps/web/src/lib/__tests__/auth-route-handler.test.ts` — Add test verifying best-effort `rt:control:disconnect` publication on sign-out.
- `apps/web/src/components/layout/app-shell.tsx` — Wrap authenticated shell content with `RealtimeProvider`.
- `package.json` (root) — Add `"realtime:test:integration": "pnpm --filter @repo/realtime test:integration"` script.

## 3. Data & Migration Plan
None — `conversations`, `conversation_participants`, `messages`, and `notifications` tables and their indexes (`conversation_participants` PK `(conversation_id, user_id)`) were already created and verified in `P1-S2`. No DDL migrations or schema changes are required.

## 4. Verification & Test Strategy

| Spec Acceptance Criterion | Automated Verification |
|---|---|
| **AC 1:** `POST /api/realtime/token` auth (`401`), CSRF (`403`), fail-closed rate limit (`429`/`503`), `Cache-Control: no-store`, 60s HS256 token | `packages/shared/src/__tests__/realtime-token.test.ts` + `apps/web/src/lib/__tests__/realtime-token-route.test.ts` |
| **AC 2:** Strict CORS allowlist (no `*`), `GET /health` `200` + `no-store`, Socket.IO rejects missing/malformed/tampered/wrong-secret/expired tokens | `apps/realtime/src/__tests__/env.test.ts` + `apps/realtime/src/__tests__/server.test.ts` + `apps/realtime/src/__tests__/realtime-server.test.ts` |
| **AC 3:** Auto-join `user:<userId>` + read-only PostgreSQL `conversation_participants` authz on `conversation:join` (`FORBIDDEN` for non-members) | `apps/realtime/src/__tests__/realtime-server.test.ts` + `apps/realtime/src/__tests__/realtime.integration.test.ts` (real Postgres) |
| **AC 4:** Redis Pub/Sub `rt:events:message` (`message:new` + `message:unread` excl. sender) & `rt:events:notification` (`notification:new`), dropping malformed payloads | `apps/realtime/src/__tests__/realtime-server.test.ts` + `apps/realtime/src/__tests__/realtime.integration.test.ts` (real Redis Pub/Sub) |
| **AC 5:** `rt:control:evict` immediately removes user sockets from `conv:<id>`, emits `conversation:evicted`, clears typing, blocks subsequent room messages | `apps/realtime/src/__tests__/realtime-server.test.ts` + `apps/realtime/src/__tests__/realtime.integration.test.ts` |
| **AC 6:** `rt:control:disconnect` immediately emits `realtime:disconnected` and terminates matching sockets (all or `sessionId`-scoped); `POST /api/auth/sign-out` publishes `session_revoked` | `apps/realtime/src/__tests__/realtime-server.test.ts` + `apps/realtime/src/__tests__/realtime.integration.test.ts` + `apps/web/src/lib/__tests__/auth-route-handler.test.ts` |
| **AC 7:** Redis presence (`presence:user:<userId>` 60s TTL, heartbeats, multi-tab, `presence:query`/`subscribe`) & typing (`typing:start`/`stop` → `typing:update`, auto-clear) with zero PostgreSQL calls | `apps/realtime/src/__tests__/realtime-server.test.ts` (asserting DB mock called 0 times) + `apps/realtime/src/__tests__/realtime.integration.test.ts` (inspecting real Redis TTL & set members) |
| **AC 8:** Client `RealtimeProvider` dynamic token fetch on connect/reconnect, 25s heartbeat, halt on `401` / `realtime:disconnected`, room re-join, silent degradation offline | `apps/web/src/components/realtime/__tests__/realtime-provider.test.tsx` |
| **AC 9:** Full unit suite, live integration suite, lint, typecheck, and builds pass | `atool verify P5-S1 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) + `pnpm realtime:test:integration` + `pnpm web:test:integration` |
