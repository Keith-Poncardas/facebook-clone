---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T09:51:24Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P5-S1 — Node.js + Socket.IO Realtime Service, Auth Tokens & Redis Pub/Sub Bridge

## 1. Traceability
- **Roadmap Phase:** `PHASE-5` (*Real-Time Infrastructure, Messaging & Notifications*)
- **Specification ID:** `P5-S1` (`realtime-service-pubsub`)
- **Depends On:** `P2-S1` (`IMPLEMENTED`), `P1-S3` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 2 & Section 5 (Unified write path in `apps/web` + separate lightweight Node.js + Socket.IO realtime service `apps/realtime` backed by Redis Pub/Sub)
  - `docs/context/project-context.md` Section 4.1 (Authenticated `/api/realtime/token` minting 60-second signed WebSocket auth tokens verified statelessly with shared secret; Redis control events on group removal & account deletion/logout)
  - `docs/context/project-context.md` Section 4.7 (`apps/realtime` Socket.IO room fan-out, online presence, and typing indicators; unified write path in `apps/web`)
  - `docs/context/project-context.md` Section 4.9 (Immediate Socket.IO force-disconnect on account deletion)
  - `docs/context/project-context.md` Section 6 & Section 7.1 (Strict origin CORS restricted to web app origin, authenticated handshakes, Zod validation for Socket.IO payloads, Redis rate limiting, sanitized errors, zero secret/PII leakage)
  - `docs/database/architecture.md` Section 1 (Hybrid PostgreSQL + Redis architectural boundary; `apps/realtime` read-only membership verification; zero authoritative state in Redis)
  - `docs/database/architecture.md` Section 2.5 (`conversations`, `conversation_participants` PK `(conversation_id, user_id)`) & Section 2.7 (Redis Pub/Sub channels `rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`; `presence:user:<userId>` Set/Heartbeat `60s` TTL)
  - `.agentic/memory/decisions.md` `ADR-001`, `ADR-005`, `ADR-007`
  - `docs/roadmap/roadmap.yaml` (`P5-S1`)

## 2. Objective & Scope

### Objective
Deliver the foundational real-time infrastructure connecting `apps/web` and `apps/realtime`: stateless short-lived (60-second) HMAC-SHA256 WebSocket auth token minting in `apps/web`, the standalone Node.js + Socket.IO service (`apps/realtime`) with strict origin CORS, handshake authentication, authorized conversation room joins, Redis Pub/Sub event & control channel fan-out (`message`, `notification`, `evict`, `disconnect`), ephemeral Redis online presence & in-room typing indicators (touching zero PostgreSQL tables), and the client-side `RealtimeProvider` / `useRealtime` hook in `apps/web` ready for `P5-S2` (Messaging) and `P5-S3` (Notifications).

### In Scope
- **Shared Realtime Contracts & Token Crypto (`packages/shared`):**
  - Browser-safe `@repo/shared` (`packages/shared/src/realtime.ts`, `packages/shared/src/redis-keys.ts`):
    - Add canonical `SOCKET_EVENTS` constants (Client → Server and Server → Client) and Zod payload/ack schemas (`conversationRoomActionSchema`, `typingClientEventSchema`, `presenceQuerySchema`, `presenceSubscriptionSchema`, `realtimeMessageUnreadEventSchema`, `realtimeDisconnectedEventSchema`).
    - Extend `realtimeDisconnectEventSchema` with optional `sessionId: z.string().uuid().optional()` (backward-compatible with existing `account-deletion.ts` callers that omit `sessionId` to disconnect all user sockets).
    - Add `SOCKET_ROOMS.presence(userId)` (`presence:<userId>`) to `packages/shared/src/redis-keys.ts`.
  - Server-only `@repo/shared/server` (`packages/shared/src/server/realtime-token.ts`):
    - Zero-dependency HMAC-SHA256 compact signed token (`HS256` JWT-compatible `header.payload.signature` using `node:crypto` `createHmac` + `timingSafeEqual`) with `signRealtimeToken` and `verifyRealtimeToken`.
    - Shared Zod env helper `parseRealtimeTokenEnv` / `getRealtimeTokenEnv` validating `REALTIME_TOKEN_SECRET` (min 32 characters, trimmed, never echoed in error messages).
- **Web App Token Minting, Publisher & Logout Disconnect (`apps/web`):**
  - `POST /api/realtime/token` (backed by testable handler factory `apps/web/src/lib/realtime-token-route.ts`):
    - Enforces `assertSameOrigin` (CSRF), `requireApiSession` (`401 Unauthorized`), and `RATE_LIMIT_POLICIES.realtimeToken` (`30` requests / `60s`, `failureMode: 'closed'`, keyed by `session.user.id`, `429` with `Retry-After` & `X-RateLimit-*` headers, `503` if Redis is unavailable).
    - Mints a 60-second signed token containing `{ sub: session.user.id, sid: session.session.id, iss: 'socialbook-web', aud: 'socialbook-realtime', iat, exp }`.
    - Responds `200 OK` with `Cache-Control: no-store`, `X-RateLimit-*` headers, and `{ token, expiresAt, ttlSeconds, userId }`.
  - Best-effort `rt:control:disconnect` publication on Better Auth `POST /api/auth/sign-out` in `apps/web/src/lib/auth-route-handler.ts` (capturing the active session before sign-out and publishing `{ userId, sessionId, reason: 'session_revoked' }` after a successful 2xx response so logged-out browser sockets are terminated immediately without blocking sign-out if Redis fails).
  - Typed server-side publisher helper (`apps/web/src/lib/realtime-publisher.ts`) wrapping `publishRealtimeEvent` with best-effort structured logging for `P5-S2` and `P5-S3` consumers.
- **Standalone Node.js + Socket.IO Realtime Service (`apps/realtime`):**
  - Update `apps/realtime/src/env.ts` to validate `NODE_ENV`, `REALTIME_PORT`, `REALTIME_CORS_ORIGIN` (single or comma-separated `http(s)` origins normalized to exact `URL.origin` values, rejecting `*` and malformed URLs), `REALTIME_TOKEN_SECRET` (min 32 chars), `REDIS_URL`, and `DATABASE_URL` (read-only membership verification).
  - Load monorepo root `.env` / local `.env` non-overriding at startup in `apps/realtime/src/index.ts`.
  - Upgrade `apps/realtime/src/server.ts` into a complete `createRealtimeServer(deps)` factory attaching `socket.io` onto the native HTTP server (preserving `GET /health` `200 OK` + `Cache-Control: no-store` and `404` for unknown paths):
    - Strict origin CORS (exact allowlist from `REALTIME_CORS_ORIGIN`, `credentials: false`, `maxHttpBufferSize: 16 * 1024`).
    - Stateless handshake auth middleware verifying `socket.handshake.auth.token` via `verifyRealtimeToken`; rejects missing, malformed, tampered, wrong-secret, or expired tokens with `UNAUTHORIZED`.
    - Automatic `user:<userId>` room join on connection.
    - Authorized `conversation:join` verifying `conversation_participants` membership against PostgreSQL (`@repo/db`) before admitting the socket to `conv:<conversationId>` (`FORBIDDEN` for non-participants).
    - `conversation:leave` leaving `conv:<conversationId>` and clearing any active typing state in that room.
    - Dedicated Redis Pub/Sub subscriber (`createRedisSubscriber`) wired via `subscribeRealtimeEvent` to all 4 canonical channels:
      1. `rt:events:message` → emits `message:new` to `conv:<conversationId>` and `message:unread` to `user:<recipientUserId>` for each recipient other than `senderId`.
      2. `rt:events:notification` → emits `notification:new` to `user:<recipientId>`.
      3. `rt:control:evict` → clears typing if active, removes all sockets of `userId` from `conv:<conversationId>`, and emits `conversation:evicted`.
      4. `rt:control:disconnect` → emits `realtime:disconnected` and force-disconnects matching sockets (`sessionId` if specified, otherwise all sockets of `userId`).
    - Ephemeral Redis online presence (`presence:user:<userId>` Set of active socket IDs with `60s` TTL refreshed by `presence:heartbeat`, `presence:query`, `presence:subscribe`/`presence:unsubscribe`, emitting `presence:update` on `0 → 1` online and `1 → 0` offline transitions) — **zero PostgreSQL queries**.
    - In-room typing indicators (`typing:start` / `typing:stop` verified against joined room `conv:<conversationId>`, broadcasting `typing:update` to other room participants, auto-clearing on disconnect/leave/evict) — **zero PostgreSQL queries**.
    - Graceful shutdown closing Pub/Sub subscriptions, Socket.IO server, HTTP server, Redis clients, and DB pool on `SIGINT`/`SIGTERM`.
- **Client-Side `RealtimeProvider` & `useRealtime` Hook (`apps/web`):**
  - Add `socket.io-client` to `apps/web`.
  - Create `apps/web/src/components/realtime/realtime-provider.tsx` mounted in authenticated `AppShell` (`apps/web/src/components/layout/app-shell.tsx`):
    - Fetches fresh 60-second auth tokens via `POST /api/realtime/token` on initial connect and every reconnect attempt via Socket.IO's `auth` callback.
    - Sends periodic `presence:heartbeat` (every 25 seconds) while connected.
    - Stops reconnecting cleanly on `401 Unauthorized` token fetch or server `realtime:disconnected` control event.
    - Degrades gracefully when `NEXT_PUBLIC_REALTIME_URL` is unset or `apps/realtime` is unreachable (no unhandled promise rejections or UI crashes).
    - Exposes typed `useRealtime()` hook (`status`, `joinConversation`, `leaveConversation`, `emitTypingStart`, `emitTypingStop`, `queryPresence`, `subscribePresence`, `unsubscribePresence`, and typed event subscription helpers returning cleanup callbacks).
- **Automated Testing:**
  - Unit tests in `packages/shared` for `signRealtimeToken` / `verifyRealtimeToken` and new realtime Zod schemas.
  - Unit tests in `apps/web` for `POST /api/realtime/token` route handler, sign-out disconnect publishing, and `RealtimeProvider` token-refresh/reconnect/disconnect lifecycle.
  - Unit/component integration tests in `apps/realtime` using real loopback Socket.IO server + `socket.io-client` verifying: invalid/expired/tampered token rejection, strict CORS rejection, authorized vs unauthorized `conversation:join`, `rt:events:message` & `rt:events:notification` fan-out, immediate `rt:control:evict`, immediate `rt:control:disconnect` (all sockets & session-scoped), online presence (multi-tab + disconnect offline), and typing indicator propagation/auto-clear with zero DB writes.
  - Live Redis Pub/Sub + PostgreSQL integration test suite in `apps/realtime` (`pnpm realtime:test:integration`) verifying real Redis Pub/Sub delivery, real `presence:user:<userId>` TTL in Redis, and real `conversation_participants` membership lookup in PostgreSQL.

### Out of Scope
- Messaging REST APIs (create DM/group, send message, history, group admin controls, mark read) and Messenger UI — implemented in **`P5-S2`**.
- Notification domain triggers, `/api/notifications` endpoints, bell dropdown/page UI, and unread count badge wiring — implemented in **`P5-S3`**.
- Right-sidebar "Contacts" live online list UI widget — deferred to **`P5-S2`** (will consume `useRealtime()` presence APIs built here).
- Multi-node Socket.IO Redis Streams/Adapter horizontal clustering (single persistent Node instance per `ADR-001` for v1).
- Unauthenticated WebSocket connections (all Socket.IO connections require a valid authenticated user token).

## 3. Functional Requirements

### 3.1 Signed Realtime Auth Token (`@repo/shared/server`)
1. `signRealtimeToken({ userId, sessionId }, secret, options?)` MUST produce a compact 3-segment base64url token (`<header>.<payload>.<signature>`):
   - Header: `{ "alg": "HS256", "typ": "JWT" }`.
   - Payload:
     - `sub`: `userId` (UUID string)
     - `sid`: `sessionId` (UUID string)
     - `iss`: `'socialbook-web'`
     - `aud`: `'socialbook-realtime'`
     - `iat`: current Unix timestamp in whole seconds
     - `exp`: `iat + ttlSeconds` (defaults to `LIMITS.REALTIME_TOKEN_TTL_SECONDS = 60`; capped at `<= 60` seconds)
   - Signature: HMAC-SHA256 over `${headerB64}.${payloadB64}` using `secret` (UTF-8), encoded as base64url without padding.
2. `verifyRealtimeToken(token, secret, options?)` MUST:
   - Reject non-strings, empty strings, tokens without exactly 3 dot-separated base64url segments, or tokens exceeding 1,024 bytes.
   - Recompute the expected HMAC-SHA256 signature and compare using `crypto.timingSafeEqual` (returning invalid immediately on byte-length mismatch without throwing).
   - Parse and verify header (`alg === 'HS256'`, `typ === 'JWT'`), rejecting `alg: 'none'` or any other algorithm.
   - Validate payload with Zod (`sub` UUID, `sid` UUID, `iss === 'socialbook-web'`, `aud === 'socialbook-realtime'`, integer `iat` and `exp`).
   - Reject expired tokens (`nowSeconds >= exp`), tokens issued in the future beyond 5 seconds clock skew (`iat > nowSeconds + 5`), or tokens whose lifetime exceeds `LIMITS.REALTIME_TOKEN_TTL_SECONDS + 5`.
   - Return a discriminated result `{ valid: true, claims }` or `{ valid: false, reason: 'malformed' | 'invalid_signature' | 'expired' | 'invalid_claims' }` without throwing uncaught errors.

### 3.2 Token Minting Endpoint (`POST /api/realtime/token`)
1. Only `POST` is supported; `GET` is not exposed (prevents accidental caching or CSRF via image/link requests).
2. Enforces `assertSameOrigin(request)` first (`403 Forbidden` on cross-origin requests).
3. Verifies the Better Auth session via `requireApiSession(request)` (`401 Unauthorized` if unauthenticated).
4. Enforces Redis sliding-window rate limiting using `RATE_LIMIT_POLICIES.realtimeToken` (`30` requests per `60` seconds, `failureMode: 'closed'`) keyed by `session.user.id`:
   - If denied, returns `429 Too Many Requests` with `Retry-After`, `X-RateLimit-*`, and `Cache-Control: no-store`.
   - If Redis fails, returns `503 Service Unavailable` (fail-closed).
5. Mints a 60-second signed token with `REALTIME_TOKEN_SECRET` (validated via `getRealtimeTokenEnv()`).
6. Returns `200 OK` with `Cache-Control: no-store`, `X-RateLimit-*` headers, and JSON `{ token, expiresAt, ttlSeconds: 60, userId }`.

### 3.3 Logout & Account-Deletion Disconnect Publishing (`apps/web`)
1. Account deletion (`apps/web/src/lib/account-deletion.ts`) already publishes `rt:control:evict` (per affected group) and `rt:control:disconnect` (`{ userId, reason: 'account_deleted' }`) post-commit — preserve this contract seamlessly.
2. In `apps/web/src/lib/auth-route-handler.ts`, when `POST /api/auth/sign-out` is called:
   - Before delegating to Better Auth, resolve the current session (best-effort; ignore if unauthenticated).
   - After Better Auth returns a `2xx` sign-out response, publish `rt:control:disconnect` with `{ userId: session.user.id, sessionId: session.session.id, reason: 'session_revoked' }` best-effort (logging any Redis error without failing sign-out).

### 3.4 Standalone Socket.IO Server (`apps/realtime`)
1. **HTTP Endpoints & Strict CORS:**
   - `GET /health` responds `200 OK` with `Cache-Control: no-store` and `{ status: 'ok', service: 'realtime', timestamp }`.
   - Any other non-Socket.IO HTTP path responds `404 Not Found` with `{ error: 'Not Found' }`.
   - Socket.IO CORS allows ONLY the exact normalized origin(s) parsed from `REALTIME_CORS_ORIGIN` (`credentials: false`). Wildcard `*` is rejected at startup validation.
   - `maxHttpBufferSize` is capped at `16_384` bytes (16 KB).
2. **Handshake Authentication:**
   - Every Socket.IO connection MUST present `handshake.auth.token` (string).
   - Middleware verifies the token statelessly via `verifyRealtimeToken(token, env.REALTIME_TOKEN_SECRET)`.
   - Invalid, missing, tampered, or expired tokens are rejected with `new Error('UNAUTHORIZED')` and logged (with reason, never logging the raw token).
   - On success, the server assigns `socket.data.userId = claims.sub` and `socket.data.sessionId = claims.sid` and immediately joins `user:<userId>`.
3. **Authorized Conversation Room Management:**
   - `conversation:join` (`{ conversationId }`):
     - Validates `conversationId` as UUID via Zod (`VALIDATION_ERROR` ack on failure).
     - Calls `verifyConversationMembership(socket.data.userId, conversationId)` (read-only Drizzle query on `conversation_participants` PK `(conversation_id, user_id)`).
     - If not a member, does NOT join the room and responds with ack `{ ok: false, code: 'FORBIDDEN', message: 'Not authorized to join this conversation.' }`.
     - If a member, joins `conv:<conversationId>`, records it in `socket.data.joinedConversations`, and responds with ack `{ ok: true, conversationId }`.
   - `conversation:leave` (`{ conversationId }`):
     - Validates `conversationId` as UUID via Zod.
     - If the socket was actively typing in `conversationId`, emits `typing:update` (`{ conversationId, userId, isTyping: false }`) to `conv:<conversationId>` and clears the typing flag.
     - Leaves `conv:<conversationId>`, removes from `socket.data.joinedConversations`, and responds with ack `{ ok: true, conversationId }`.
4. **Redis Pub/Sub Event & Control Bridge:**
   - Uses a dedicated Redis subscriber (`createRedisSubscriber`) distinct from the command Redis client (`createRedisClient`) used for presence commands.
   - Subscribes via `subscribeRealtimeEvent` (which enforces Zod validation and safely drops malformed/invalid payloads) to all 4 canonical channels:
     - **`rt:events:message`:**
       - Emits `message:new` (`payload.message`) to `conv:<payload.conversationId>`.
       - For every `recipientUserId` in `payload.recipientUserIds` where `recipientUserId !== payload.message.senderId`, emits `message:unread` (`{ conversationId: payload.conversationId, messageId: payload.message.id, senderId: payload.message.senderId, createdAt: payload.message.createdAt }`) to `user:<recipientUserId>`.
     - **`rt:events:notification`:**
       - Emits `notification:new` (`payload`) to `user:<payload.recipientId>`.
     - **`rt:control:evict`:**
       - Finds all sockets currently in `user:<payload.userId>`.
       - For each socket: if typing in `payload.conversationId`, broadcasts `typing:update` (`isTyping: false`) to `conv:<payload.conversationId>`; removes the socket from `conv:<payload.conversationId>` (`socket.leave(...)`); removes from `joinedConversations`; emits `conversation:evicted` (`payload`) to that socket.
       - Subsequent `rt:events:message` or `typing:update` events on `conv:<payload.conversationId>` MUST NOT be delivered to the evicted user.
     - **`rt:control:disconnect`:**
       - Finds all sockets currently in `user:<payload.userId>`.
       - If `payload.sessionId` is provided, filters to sockets where `socket.data.sessionId === payload.sessionId`; if `payload.sessionId` is omitted, targets ALL sockets of `payload.userId`.
       - Emits `realtime:disconnected` (`{ reason: payload.reason }`) to each target socket and immediately terminates it via `socket.disconnect(true)`.
5. **Ephemeral Online Presence (Redis Only — Zero PostgreSQL Access):**
   - Redis key: `presence:user:<userId>` (Redis Set storing active `socket.id` values, TTL `REDIS_TTLS.PRESENCE_SECONDS = 60`).
   - On socket connect: `SADD presence:user:<userId> <socket.id>` + `EXPIRE presence:user:<userId> 60`. If cardinality transitions to `1`, emits `presence:update` (`{ userId, status: 'online' }`) to `presence:<userId>`.
   - On `presence:heartbeat`: re-executes `SADD presence:user:<userId> <socket.id>` + `EXPIRE presence:user:<userId> 60` (and responds with optional ack `{ ok: true, ttlSeconds: 60 }`).
   - On socket disconnect: `SREM presence:user:<userId> <socket.id>` and checks remaining `SCARD`. If `0`, deletes key and emits `presence:update` (`{ userId, status: 'offline', lastSeenAt: new Date().toISOString() }`) to `presence:<userId>`.
   - On `presence:query` (`{ userIds }`, 1..100 UUIDs): checks Redis `SCARD` for each requested user ID and returns ack `{ ok: true, statuses }` mapping each `userId` to `'online'` (`SCARD > 0`) or `'offline'` (`SCARD === 0`).
   - On `presence:subscribe` / `presence:unsubscribe` (`{ userIds }`, 1..100 UUIDs; max 200 total watched users per socket): joins/leaves `presence:<targetUserId>` rooms so the client receives live `presence:update` transitions.
   - Presence handlers MUST NOT import or query PostgreSQL.
6. **In-Room Typing Indicators (Memory/Socket.IO Only — Zero PostgreSQL Access):**
   - `typing:start` / `typing:stop` (`{ conversationId }`):
     - Validates payload via Zod.
     - Checks `socket.rooms.has(SOCKET_ROOMS.conversation(conversationId))`; silently ignores (or returns `{ ok: false, code: 'FORBIDDEN' }` if ack callback provided) when the socket has not joined that conversation room.
     - Updates `socket.data.typingConversations` and broadcasts `typing:update` (`{ conversationId, userId: socket.data.userId, isTyping }`) via `socket.to(SOCKET_ROOMS.conversation(conversationId))` (excludes the typing sender).
   - On socket disconnect, `conversation:leave`, or `rt:control:evict`, any active typing conversation for that socket automatically emits `typing:update` (`isTyping: false`) so stale typing indicators never persist.
   - Typing handlers MUST NOT import or query PostgreSQL.

### 3.5 Client `RealtimeProvider` & `useRealtime` Hook (`apps/web`)
1. Mounted inside `AppShell` (`apps/web/src/components/layout/app-shell.tsx`) for authenticated users, reading `NEXT_PUBLIC_REALTIME_URL`.
2. Connects lazily on the client using `socket.io-client` with:
   - `autoConnect: true`, `withCredentials: false`, `transports: ['websocket', 'polling']`
   - Bounded exponential reconnection (`reconnectionDelay: 1_000`, `reconnectionDelayMax: 15_000`)
   - Dynamic `auth: (cb) => ...` callback that calls `POST /api/realtime/token` (same-origin `credentials: 'same-origin'`) on every connect and reconnect attempt to obtain a fresh 60-second signed token.
3. Auth & eviction termination handling:
   - If `POST /api/realtime/token` returns `401`, stops reconnection attempts immediately and sets `status: 'disconnected'`.
   - When the server emits `realtime:disconnected` (`account_deleted` or `session_revoked`), disables auto-reconnect, closes the socket, and sets `status: 'disconnected'`.
4. While `status === 'connected'`, sends `presence:heartbeat` every `25_000ms` (cleared on disconnect/unmount).
5. Tracks active joined conversation IDs so that after an automatic reconnect (e.g., temporary network drop), joined rooms are transparently re-joined (unless explicitly left or evicted via `conversation:evicted`).
6. If `NEXT_PUBLIC_REALTIME_URL` is missing or the realtime server is unavailable, remains silent and non-blocking (`status: 'disconnected'` or `'reconnecting'`) so pages like `/feed`, `/u/[username]`, `/posts/[id]`, `/search`, and `/settings` operate with zero visual or console errors.

## 4. Data & Interface Contracts

### 4.1 Environment Variables
| Variable | Service(s) | Validation | Notes |
|---|---|---|---|
| `REALTIME_TOKEN_SECRET` | `apps/web`, `apps/realtime` | `string`, trimmed, `min(32)` | Shared HMAC-SHA256 secret (never echoed in errors/logs; server-only) |
| `REALTIME_PORT` | `apps/realtime` | Integer `1..65535`, default `4000` | Listening HTTP/Socket.IO port |
| `REALTIME_CORS_ORIGIN` | `apps/realtime` | One or comma-separated valid `http(s)` origins (no `*`) | Exact normalized allowlist for Socket.IO CORS |
| `REDIS_URL` | `apps/web`, `apps/realtime` | Valid `redis://` or `rediss://` URL | TLS automatically enabled for `rediss://` via `@repo/shared/server` |
| `DATABASE_URL` | `apps/web`, `apps/realtime` | Valid `postgres://` or `postgresql://` URL | Used read-only by `apps/realtime` for `conversation_participants` membership check |
| `NEXT_PUBLIC_REALTIME_URL` | `apps/web` (client + CSP) | Valid `http(s)` or `ws(s)` URL | Already wired into `next.config.ts` CSP `connect-src` |

### 4.2 Database Access (Read-Only in `apps/realtime`)
- No schema migrations required (`conversations`, `conversation_participants`, `messages`, `notifications` already exist from `P1-S2`).
- `apps/realtime` executes ONLY one read-only primary-key lookup on `conversation:join`:
  ```sql
  SELECT 1
  FROM conversation_participants
  WHERE conversation_id = $1 AND user_id = $2
  LIMIT 1
  ```
- Presence and typing execute **zero** SQL queries.

### 4.3 HTTP API Contract (`apps/web`)
- **`POST /api/realtime/token`**
  - Request: Empty body (or ignored), same-origin `Origin`/`Referer`, Better Auth session cookie.
  - Response `200 OK` (`Cache-Control: no-store`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`):
    ```json
    {
      "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
      "expiresAt": "2026-12-02T10:01:00.000Z",
      "ttlSeconds": 60,
      "userId": "019..."
    }
    ```
  - Error responses (standard sanitized `ApiErrorBody` with `Cache-Control: no-store`):
    - `401 UNAUTHORIZED` — unauthenticated
    - `403 FORBIDDEN` — failed `assertSameOrigin` CSRF check
    - `429 RATE_LIMITED` — exceeded `30 / 60s` (with `Retry-After`)
    - `503 SERVICE_UNAVAILABLE` — Redis unavailable (fail-closed)

### 4.4 Canonical Socket.IO Event & Room Contracts (`@repo/shared`)
- **Rooms (`SOCKET_ROOMS`):**
  - `user:<userId>` — auto-joined per authenticated socket
  - `conv:<conversationId>` — joined only after DB participant verification
  - `presence:<userId>` — subscribed by clients watching `userId`'s online/offline status
- **Client → Server Events (`SOCKET_EVENTS`):**
  - `conversation:join`: `{ conversationId: uuid }` → Ack `{ ok: true, conversationId } | { ok: false, code, message }`
  - `conversation:leave`: `{ conversationId: uuid }` → Ack `{ ok: true, conversationId } | { ok: false, code, message }`
  - `typing:start`: `{ conversationId: uuid }`
  - `typing:stop`: `{ conversationId: uuid }`
  - `presence:heartbeat`: `{}` (optional ack `{ ok: true, ttlSeconds: 60 }`)
  - `presence:query`: `{ userIds: uuid[] (1..100) }` → Ack `{ ok: true, statuses: Record<uuid, 'online' | 'offline'> } | { ok: false, code, message }`
  - `presence:subscribe`: `{ userIds: uuid[] (1..100) }` → Ack `{ ok: true, watchedCount: number } | { ok: false, code, message }`
  - `presence:unsubscribe`: `{ userIds: uuid[] (1..100) }` → Ack `{ ok: true, watchedCount: number } | { ok: false, code, message }`
- **Server → Client Events (`SOCKET_EVENTS`):**
  - `message:new`: `RealtimeMessagePayload` (to `conv:<conversationId>`)
  - `message:unread`: `{ conversationId: uuid, messageId: uuid, senderId: uuid | null, createdAt: isoDateTime }` (to `user:<recipientUserId>`)
  - `notification:new`: `RealtimeNotificationEvent` (to `user:<recipientId>`)
  - `conversation:evicted`: `RealtimeEvictEvent` (`{ userId, conversationId, reason }`)
  - `realtime:disconnected`: `{ reason: 'account_deleted' | 'session_revoked' }`
  - `typing:update`: `TypingIndicatorEvent` (`{ conversationId, userId, isTyping }`)
  - `presence:update`: `PresenceStatusEvent` (`{ userId, status: 'online' | 'offline', lastSeenAt? }`)

### 4.5 Redis Pub/Sub & Presence Keyspace
- Channels (`REDIS_CHANNELS`): `rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`.
- Presence key (`REDIS_KEYS.presenceUser(userId)`): `presence:user:<userId>` (Set of `socket.id`, TTL `60s`).

## 5. Edge Cases, Error Handling & Security
- **No Cross-Site Cookies on WebSockets:** `apps/realtime` uses `credentials: false` and verifies short-lived 60s HMAC tokens from `handshake.auth.token`, avoiding third-party cookie restrictions between Vercel (`apps/web`) and the persistent Node host (`apps/realtime`).
- **Constant-Time Signature Verification & Algorithm Pinning:** Token verification enforces `alg === 'HS256'`, checks signature length before `crypto.timingSafeEqual`, rejects expired or over-TTL tokens, and never logs raw token strings or `REALTIME_TOKEN_SECRET`.
- **Fail-Closed Token Rate Limit:** `POST /api/realtime/token` uses `RATE_LIMIT_POLICIES.realtimeToken` (`30 / 60s`, `failureMode: 'closed'`) to prevent token-minting abuse.
- **Strict Room Authorization:** Joining `conv:<conversationId>` always checks `conversation_participants` in PostgreSQL; non-members receive `FORBIDDEN` and cannot listen to `message:new` or emit `typing:start`/`typing:stop` into rooms they have not joined.
- **Immediate Eviction & Force-Disconnect:**
  - `rt:control:evict` executes `socket.leave('conv:<id>')` immediately across all open tabs of the evicted user so they receive zero subsequent messages even without disconnecting their socket.
  - `rt:control:disconnect` emits `realtime:disconnected` and calls `socket.disconnect(true)` immediately, stopping reconnection in `RealtimeProvider`.
- **Multi-Tab Presence Accuracy:** Because `presence:user:<userId>` is a Redis Set of socket IDs, closing one of two open tabs leaves the user `'online'` until the last tab disconnects (or all heartbeats expire after 60s).
- **Stale Typing Cleanup:** Disconnecting, leaving a room, or being evicted automatically clears active typing indicators (`typing:update` with `isTyping: false`).
- **Malformed Pub/Sub & Socket Payloads:** All incoming Redis Pub/Sub messages and Socket.IO client payloads are Zod-validated; malformed JSON or invalid schemas are logged safely (without secrets/PII) and dropped/acked with `VALIDATION_ERROR` without crashing the realtime process.
- **Presence Subscription Abuse Cap:** Each socket may watch at most `200` `presence:<userId>` rooms and query at most `100` user IDs per `presence:query` call.
- **Zero Impact When Realtime Is Offline:** `RealtimeProvider` degrades silently when `NEXT_PUBLIC_REALTIME_URL` is unset or unreachable, preserving all existing HTTP SSR/API flows and Playwright tests.

## 6. Acceptance Criteria
- [ ] `POST /api/realtime/token` requires an authenticated Better Auth session and same-origin request (`401`/`403` otherwise), enforces `RATE_LIMIT_POLICIES.realtimeToken` (`429` with `Retry-After` on burst, fail-closed `503` if Redis errors), returns `Cache-Control: no-store`, and mints a 60-second HS256 signed token verified statelessly by `apps/realtime`.
- [ ] `apps/realtime` enforces strict origin CORS from `REALTIME_CORS_ORIGIN` (rejecting disallowed origins and disallowing `*`), serves `GET /health` (`200 OK`, `Cache-Control: no-store`), and rejects Socket.IO connections with missing, malformed, tampered, wrong-secret, or expired tokens (`UNAUTHORIZED`).
- [ ] `apps/realtime` auto-joins authenticated sockets to `user:<userId>` and authorizes `conversation:join` against PostgreSQL `conversation_participants`, admitting valid participants to `conv:<conversationId>` and rejecting non-participants with `FORBIDDEN`.
- [ ] Publishing valid payloads to `rt:events:message` and `rt:events:notification` over Redis Pub/Sub fans out `message:new` (to `conv:<id>`), `message:unread` (to `user:<recipientId>` excluding sender), and `notification:new` (to `user:<recipientId>`) in real time while safely dropping malformed payloads.
- [ ] Publishing `rt:control:evict` immediately removes all target user sockets from `conv:<conversationId>`, emits `conversation:evicted`, clears active typing, and prevents subsequent messages in that room from reaching the evicted user.
- [ ] Publishing `rt:control:disconnect` immediately emits `realtime:disconnected` and terminates all matching active sockets for the deleted or logged-out user (`sessionId`-scoped when provided, or all user sockets when omitted), and `POST /api/auth/sign-out` publishes `session_revoked` best-effort.
- [ ] Online presence (`presence:user:<userId>` Redis Set with 60s TTL, heartbeats, multi-tab transitions, `presence:query`/`presence:subscribe`) and in-room typing indicators (`typing:start`/`typing:stop` → `typing:update`, auto-cleared on leave/evict/disconnect) propagate in real time with **zero PostgreSQL reads or writes**.
- [ ] Client `RealtimeProvider` / `useRealtime` in `apps/web` fetches fresh tokens via `POST /api/realtime/token` on connect and reconnect, sends periodic presence heartbeats, halts reconnect on `401` or `realtime:disconnected`, and degrades cleanly without errors when the realtime server is unavailable.
- [ ] Unit tests (`packages/shared`, `apps/web`, `apps/realtime`), live Redis + PostgreSQL realtime integration tests, lint, typecheck, and production builds (`@repo/shared`, `@repo/db`, `@repo/realtime`, `@repo/web`) all pass cleanly.
