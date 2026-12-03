---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-01T16:56:38Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P1-S3 — Redis Client, Rate Limiter & Shared Security Utilities

## 1. Traceability
- **Roadmap Phase:** `PHASE-1` (*Monorepo Foundation, Data Layer & Core Infrastructure*)
- **Specification ID:** `P1-S3` (`redis-rate-limit-security`)
- **Depends On:** `P1-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4 (Domain Caps, Upload Limits, Text-Only Messaging, Realtime Handshake & Eviction)
  - `docs/context/project-context.md` Section 5 (Technology Stack & Monorepo Workspace Layout — `packages/shared`, Redis, Zod)
  - `docs/context/project-context.md` Section 6 (External Integrations — Managed TLS Redis)
  - `docs/context/project-context.md` Section 7.1 (Security — Input Validation, Rate Limiting, CSRF/Origin Protection, Sanitized Errors, Structured Logging)
  - `docs/database/architecture.md` Section 2.7 (Redis Ephemeral Keyspace & Pub/Sub Contracts)
  - `.agentic/memory/decisions.md` `ADR-001`, `ADR-005`, `ADR-006`, `ADR-007`
  - `docs/roadmap/roadmap.yaml` (`P1-S3`)

## 2. Objective & Scope

### Objective
Establish the shared Redis infrastructure, sliding-window rate limiter, browser-safe Zod domain validation & realtime contracts, CSRF/origin validation helpers, centralized sanitized API error handling, and secret-redacting structured logger so all Phase 2–5 API routes, Server Actions, and `apps/realtime` consumers share a single, tested security and contract layer.

### In Scope
- **Browser-Safe Shared Contracts (`@repo/shared` root export `.`):**
  - Authoritative domain constants and caps (username rules & 30-day cooldown, display name/bio/password caps, 5,000-char post cap, 4-image post cap, 4 MB post / 2 MB avatar byte & MIME caps, 2,000-char comment & 3-level depth cap, 2,000-char text-only message cap, 50-member group chat cap, pagination bounds, 60s realtime token TTL, and canonical enum value tuples).
  - Canonical Redis keyspace and Pub/Sub channel name builders matching `docs/database/architecture.md` Section 2.7 (`rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`, `presence:user:<id>`, `rl:<scope>:<key>`, `cache:unread:notif:<id>`, `cache:profile:<username>`, `ba:session:<token>`), plus Socket.IO room key helpers (`conv:<id>`, `user:<id>`).
  - Shared Zod validation schemas for auth/profile inputs, media upload metadata, posts (create/edit/share), comments (create/edit/reply-lock), direct & group messaging (strict text-only), search, and cursor pagination.
  - Typed realtime event contracts & Zod schemas for all four Redis Pub/Sub channels and Socket.IO presence/typing events.
  - Typed application error hierarchy (`AppError`, `ErrorCode`) and pure error sanitizer (`sanitizeError`) guaranteed to strip stack traces, SQL/database metadata, and internal implementation details.
- **Server-Only Shared Infrastructure (`@repo/shared/server` subpath export):**
  - Zod-validated Redis environment parser (`parseRedisEnv`, `getRedisEnv`, `isTlsRedisUrl`, `redactRedisUrl`) supporting local `redis://` and production authenticated TLS `rediss://` URLs without leaking credentials in errors or logs.
  - Shared `ioredis`-based Redis client factory (`createRedisClient`, `getRedisClient`, `createRedisSubscriber`, `closeRedisClients`, `pingRedis`) with TLS configuration for `rediss://`, HMR-safe singleton caching, dedicated Pub/Sub subscriber duplication, and Zod-validated Pub/Sub publish/subscribe helpers.
  - Atomic Redis-backed sliding-window rate limiter (`SlidingWindowRateLimiter`, `checkRateLimit`, `RATE_LIMIT_POLICIES`, `buildRateLimitHeaders`) using a single Redis Lua script over sorted sets (`ZREMRANGEBYSCORE` / `ZCARD` / `ZADD` / `PEXPIRE`), returning structured allow/deny decisions with exact `Retry-After` and `X-RateLimit-*` metadata, configurable `closed` vs `open` failure modes, and injectable backend support for deterministic unit tests.
  - Secret- and PII-redacting structured JSON logger (`createLogger`) that masks credentials, tokens, cookies, passwords, and embedded database/Redis URL secrets.
- **Web App Security Adapters (`apps/web/src/lib/`):**
  - CSRF / Origin validation helper (`validateRequestOrigin`, `getClientIp`) enforcing same-origin `Origin` (with safe `Referer` fallback) on state-changing HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) and rejecting cross-origin or missing-origin mutations with HTTP `403`.
  - Centralized Next.js API error handler (`handleApiError`, `createErrorResponse`, `createRateLimitResponse`) converting `AppError`, `ZodError`, rate-limit denials, and unexpected/DB errors into consistent sanitized JSON responses with `Cache-Control: no-store` and structured server-side logging.
- **Automated Tests & Workspace Config:**
  - Fast, Redis-free unit tests across `packages/shared` and `apps/web` wired into `pnpm test` (`atool verify P1-S3`).
  - Isolated live Redis integration test suite (`pnpm redis:test:integration` using `TEST_REDIS_URL`) verifying live Redis `PING`, Lua sliding-window rate limiting (`429` + `Retry-After` + window expiry), and real Pub/Sub fan-out between publisher and subscriber connections.
  - Updated `.env.example` documenting `TEST_REDIS_URL` alongside `REDIS_URL`.

### Out of Scope
- Better Auth runtime setup, login/signup endpoints, or Redis session storage adapter wiring (`P2-S1`).
- Cloudinary SDK integration or magic-byte file signature inspection (`P2-S3`).
- Socket.IO server runtime, JWT/HMAC WebSocket auth token minting (`/api/realtime/token`), or live room/presence handlers (`P5-S1`).
- Attaching rate limiting or CSRF middleware to domain endpoints that do not exist yet (`PHASE-2` through `PHASE-5`).
- Eagerly requiring `REDIS_URL` inside `apps/web/src/lib/env.ts` or `apps/realtime/src/env.ts` (deferred to `P2-S1` / `P5-S1` per incremental env validation convention so `P1-S1` standalone web/realtime smoke tests remain decoupled).

## 3. Functional Requirements

### 3.1 Browser-Safe `@repo/shared` vs Server-Only `@repo/shared/server` Boundary
1. `packages/shared` MUST maintain a strict separation between browser-safe code and Node/server-only code via `package.json` `exports`:
   - `@repo/shared` (`.`): Pure TypeScript + `zod` only. Zero Node.js built-ins and zero `ioredis` imports so Client Components in `apps/web` can safely import constants, Zod schemas, realtime event types, and error codes.
   - `@repo/shared/server` (`./server`): Server-only exports containing Redis env validation, `ioredis` client factory, Pub/Sub helpers, sliding-window rate limiter, and structured logger.

### 3.2 Domain Constants & Zod Validation Schemas (`@repo/shared`)
1. Export authoritative domain constants matching `docs/context/project-context.md` Section 4 and `docs/database/architecture.md`:
   - Usernames: 3–30 chars, regex `^[a-z0-9_]{3,30}$`, 30-day change cooldown (`USERNAME_CHANGE_COOLDOWN_DAYS = 30`).
   - Display name: 1–100 chars; Bio: max 500 chars; Password: 8–128 chars.
   - Posts: content max 5,000 chars; max 4 images per post; post image max 4,194,304 bytes (4 MB), allowed MIME types `image/jpeg`, `image/png`, `image/webp`, `image/gif`.
   - Avatars: max 2,097,152 bytes (2 MB), allowed MIME types `image/jpeg`, `image/png`, `image/webp` (GIF explicitly disallowed).
   - Comments: content 1–2,000 chars; max nesting depth 3.
   - Messaging: text-only body 1–2,000 chars; group chat name 1–100 chars; group chat max 50 members.
   - Pagination: default page size 20, max page size 50.
   - Realtime token TTL: 60 seconds.
   - Canonical enum tuples matching `@repo/db`: `THEME_PREFERENCES`, `MEDIA_PURPOSES`, `POST_VISIBILITIES`, `FRIENDSHIP_STATUSES`, `CONVERSATION_TYPES`, `PARTICIPANT_ROLES`, `NOTIFICATION_TYPES`.
2. Export composable Zod validation schemas enforcing all caps and business constraints:
   - `usernameSchema` normalizes trim/lowercase checks and rejects uppercase, spaces, hyphens, or out-of-range lengths.
   - `createPostSchema` enforces `content` <= 5,000 chars, `mediaAssetIds` array of at most 4 unique UUIDs, `visibility` (`PUBLIC` default), optional `sharedPostId`, and requires at least one of: non-empty trimmed `content`, `>= 1` `mediaAssetIds`, or `sharedPostId`.
   - `mediaUploadMetadataSchema` discriminates by `purpose` (`POST_IMAGE` vs `AVATAR`) and enforces the exact byte-size and MIME allowlist per purpose (rejecting GIFs for `AVATAR` and oversized payloads for both).
   - `sendMessageSchema` uses `.strict()` object validation accepting only `{ body }` (trimmed, 1–2,000 chars) so any attempt to pass file/image/attachment fields is deterministically rejected.
   - `createGroupConversationSchema` validates `name` (1–100 chars) and unique `memberIds` (1 to `GROUP_CHAT_MAX_MEMBERS - 1` = 49 other UUIDs, keeping total participants including creator <= 50).
   - `cursorPaginationSchema` validates optional `cursor` string and `limit` (integer 1–50, default 20).

### 3.3 Redis Keyspace & Typed Realtime Event Contracts (`@repo/shared`)
1. Export canonical Redis channel constants (`REDIS_CHANNELS`) and key builders (`REDIS_KEYS`) matching `docs/database/architecture.md` Section 2.7:
   - Channels: `rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`.
   - Keys: `presence:user:<userId>`, `rl:<scope>:<key>`, `cache:unread:notif:<userId>`, `cache:profile:<username>`, `ba:session:<token>`.
   - Default TTL constants (`REDIS_TTLS`: `PRESENCE_SECONDS = 60`, `UNREAD_NOTIF_SECONDS = 300`, `PROFILE_CACHE_SECONDS = 60`).
   - Socket.IO room builders: `SOCKET_ROOMS.conversation(id)` -> `conv:<id>`, `SOCKET_ROOMS.user(id)` -> `user:<id>`.
2. Export Zod schemas and TypeScript types for each Pub/Sub channel payload and presence/typing event:
   - `realtimeMessageEventSchema` (`rt:events:message`)
   - `realtimeNotificationEventSchema` (`rt:events:notification`)
   - `realtimeEvictEventSchema` (`rt:control:evict`)
   - `realtimeDisconnectEventSchema` (`rt:control:disconnect`)
   - `typingIndicatorEventSchema` & `presenceStatusEventSchema`

### 3.4 Redis Environment Validation & TLS Client Factory (`@repo/shared/server`)
1. `parseRedisEnv(rawEnv)` / `getRedisEnv()` validates `REDIS_URL`:
   - Required non-empty URL with protocol `redis:` or `rediss:`.
   - Formats validation failures through `formatZodEnvError('@repo/shared:redis', error)` without echoing the raw URL or password.
2. `isTlsRedisUrl(url)` returns `true` for `rediss:` URLs and `false` for `redis:` URLs.
3. `redactRedisUrl(url)` replaces embedded username/password credentials with `***` before logging or diagnostics.
4. `createRedisClient(options)` builds a configured `ioredis` instance:
   - Accepts explicit `url` (defaulting to `getRedisEnv().REDIS_URL`) and optional overrides (`lazyConnect`, `maxRetriesPerRequest`, `keyPrefix`, `tls`).
   - Automatically enables TLS (`tls: { rejectUnauthorized: true }`, overridable via options) whenever `isTlsRedisUrl(url)` is `true`.
   - Applies bounded exponential reconnect backoff (capped retry delay) and attaches safe error logging via the structured logger (never printing raw credentials).
5. `getRedisClient()` provides a `globalThis`-cached singleton client (safe across Next.js dev HMR), `createRedisSubscriber()` creates a dedicated connection for `SUBSCRIBE` mode, `pingRedis(client)` checks liveness (`'PONG'`), and `closeRedisClients()` cleanly disconnects managed clients (`quit()` with `disconnect()` fallback).
6. Typed Pub/Sub helpers (`publishRealtimeEvent(client, channel, payload)` and `subscribeRealtimeEvent(subscriber, channel, handler)`) validate payloads against the channel's Zod schema before publishing and upon receipt (logging and dropping malformed messages instead of crashing the subscriber).

### 3.5 Redis-Backed Sliding-Window Rate Limiter (`@repo/shared/server`)
1. Implement an atomic sliding-window rate limiter backed by Redis Lua (`EVAL`) on sorted sets keyed by `REDIS_KEYS.rateLimit(policy.scope, identifier)`:
   - Removes entries older than `nowMs - windowMs` (`ZREMRANGEBYSCORE`).
   - Counts remaining entries (`ZCARD`).
   - If `count >= limit`: rejects the request WITHOUT adding a new entry, reads the oldest entry's timestamp (`ZRANGE ... 0 0 WITHSCORES`), and computes `retryAfterSeconds = Math.max(1, Math.ceil((oldestMs + windowMs - nowMs) / 1000))` and `resetAt = oldestMs + windowMs`.
   - If `count < limit`: adds a unique member (`${nowMs}:${nonce}`) scored at `nowMs` (`ZADD`), sets `PEXPIRE` to `windowMs`, and returns `allowed: true`, `remaining: limit - count - 1`, `resetAt: nowMs + windowMs`.
2. Support an injectable minimal `RateLimitRedisClient` interface (`eval(...)`) so unit tests can exercise exact sliding-window semantics, expiry rollovers, concurrency ordering, and error handling without a live Redis process.
3. Export named policy presets (`RATE_LIMIT_POLICIES`) covering all sensitive flows from `project-context.md` Section 7.1 (`authSignIn`, `authSignUp`, `uploads`, `postsCreate`, `commentsCreate`, `friendRequests`, `messagesSend`, `usernameChange`, `realtimeToken`) while allowing custom per-endpoint policies (`{ scope, limit, windowSeconds, failureMode }`).
4. Support configurable Redis outage handling via `failureMode`:
   - `'closed'` (default for auth/upload/account-sensitive policies): denies the request cleanly with `SERVICE_UNAVAILABLE` (`503`) or safe throttle error and logs the failure.
   - `'open'` (optional for non-critical social reads/writes): allows the request with degraded metadata and logs a structured warning.
5. Export `buildRateLimitHeaders(result)`:
   - Always emits `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (Unix epoch seconds).
   - Emits `Retry-After` (integer seconds `>= 1`) whenever `result.allowed === false`.

### 3.6 Structured Logger (`@repo/shared/server`)
1. `createLogger(context)` outputs newline-delimited JSON records containing `timestamp`, `level`, `service`, `message`, and optional redacted `meta`.
2. Automatically redacts sensitive keys (case-insensitive substring match on `password`, `secret`, `token`, `authorization`, `cookie`, `apikey`, `api_key`, `credential`, `privatekey`, `sessiontoken`) recursively across objects/arrays, and scrubs credentials embedded in URL strings (`protocol://user:pass@host` -> `protocol://***@host`).
3. Serializes `Error` instances safely inside `meta` (`name`, `message`, optional `code`, and `stack` only in non-production or explicitly structured server logs — never exposed to HTTP clients).

### 3.7 Centralized Sanitized Error Handling & CSRF / Origin Protection (`@repo/shared` & `apps/web`)
1. Export `AppError` and `ErrorCode` from `@repo/shared` plus `sanitizeError(error)`:
   - `AppError` maps directly to `{ statusCode, body: { error: { code, message, details? } }, headers? }`.
   - `ZodError` maps to `400 VALIDATION_ERROR` with sanitized field issues (`{ path, message }` only — never echoing raw submitted secret values).
   - Any other error (including PostgreSQL/Drizzle errors with `query`, `detail`, `constraint`, `table`, `schema`, `ioredis` errors, or generic `Error` with stack traces) maps to `500 INTERNAL_SERVER_ERROR` with generic message `"An unexpected error occurred."` and zero internal fields or stack traces.
2. Export `handleApiError(error, options)` and `createRateLimitResponse(result)` in `apps/web/src/lib/api-error.ts`:
   - Logs internal error context via `createLogger('web-api')` (including route/method/requestId).
   - Returns a JSON `Response` / `NextResponse` with `Content-Type: application/json`, `Cache-Control: no-store`, and rate-limit headers when applicable (`429` + `Retry-After`).
3. Export `validateRequestOrigin(request, allowedOrigins)` and `getClientIp(request)` in `apps/web/src/lib/csrf.ts`:
   - Allows safe HTTP methods (`GET`, `HEAD`, `OPTIONS`) unconditionally.
   - For state-changing methods (`POST`, `PUT`, `PATCH`, `DELETE`), verifies the `Origin` header matches an allowed origin (exact scheme + host + port). If `Origin` is absent, accepts a valid `Referer` whose parsed origin matches an allowed origin.
   - Rejects missing or non-matching `Origin`/`Referer` with `AppError` (`403 FORBIDDEN`, code `'FORBIDDEN'`, message `'Cross-origin request rejected.'`).
   - `getClientIp(request)` extracts the first valid client IP from `x-forwarded-for` or `x-real-ip`, falling back to `'unknown'`.

## 4. Data & Interface Contracts

### 4.1 Package Exports
- **`@repo/shared` (browser-safe):**
  - `APP_NAME`, `NODE_ENV_VALUES`, `formatZodEnvError` (preserved from `P1-S1`)
  - Domain constants & enum tuples (`LIMITS`, `POST_IMAGE_MIME_TYPES`, `AVATAR_IMAGE_MIME_TYPES`, `POST_VISIBILITIES`, `NOTIFICATION_TYPES`, etc.)
  - Redis keyspace & room constants (`REDIS_CHANNELS`, `REDIS_KEYS`, `REDIS_TTLS`, `SOCKET_ROOMS`)
  - Zod schemas (`usernameSchema`, `createPostSchema`, `editPostSchema`, `sharePostSchema`, `createCommentSchema`, `editCommentSchema`, `mediaUploadMetadataSchema`, `sendMessageSchema`, `createDirectConversationSchema`, `createGroupConversationSchema`, `renameGroupSchema`, `searchQuerySchema`, `cursorPaginationSchema`, etc.)
  - Realtime event schemas & types (`realtimeMessageEventSchema`, `realtimeNotificationEventSchema`, `realtimeEvictEventSchema`, `realtimeDisconnectEventSchema`, `typingIndicatorEventSchema`, `presenceStatusEventSchema`)
  - Error contracts (`AppError`, `ERROR_CODES`, `ErrorCode`, `ApiErrorBody`, `sanitizeError`)
- **`@repo/shared/server` (Node/server-only):**
  - Redis env & client (`parseRedisEnv`, `getRedisEnv`, `isTlsRedisUrl`, `redactRedisUrl`, `createRedisClient`, `getRedisClient`, `createRedisSubscriber`, `closeRedisClients`, `pingRedis`, `publishRealtimeEvent`, `subscribeRealtimeEvent`)
  - Rate limiter (`checkRateLimit`, `createRateLimiter`, `RATE_LIMIT_POLICIES`, `buildRateLimitHeaders`, `RateLimitPolicy`, `RateLimitResult`)
  - Structured logger (`createLogger`, `redactSensitiveData`, `Logger`)
- **`apps/web/src/lib/`:**
  - `api-error.ts` (`handleApiError`, `createErrorResponse`, `createRateLimitResponse`)
  - `csrf.ts` (`validateRequestOrigin`, `assertSameOrigin`, `getClientIp`)

### 4.2 Standard Sanitized Error JSON Contract
```json
{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Please try again later.",
    "details": [
      { "path": "content", "message": "Must be at most 5000 characters" }
    ]
  }
}
```
- `details` is optional and populated only for safe `VALIDATION_ERROR` field issues.
- `stack`, `cause`, `query`, `sql`, `detail`, `constraint`, and internal file paths MUST NEVER appear in any client response.

### 4.3 Environment Variables
- `REDIS_URL` (documented in `.env.example`, validated by `parseRedisEnv` / `getRedisEnv`) — e.g. `redis://localhost:6379` (dev) or `rediss://default:<password>@<host>:<port>` (prod TLS).
- `TEST_REDIS_URL` (optional, documented in `.env.example`) — isolated Redis connection URL used exclusively by `pnpm redis:test:integration`.

## 5. Edge Cases, Error Handling & Security
- **Client Bundle Safety:** `apps/web` Client Components importing `@repo/shared` MUST NOT pull `ioredis` or Node core modules into client bundles; verified by `pnpm build` (Next.js production build) and explicit subpath exports.
- **Credential Hygiene:** `REDIS_URL` passwords must never appear in Zod env error messages, Redis connection error logs, or HTTP responses (`redactRedisUrl` + `redactSensitiveData`).
- **Rate Limiter Edge Cases:**
  - Simultaneous requests at the exact limit boundary are serialized atomically inside Redis Lua so concurrency cannot bypass the cap.
  - Requests rejected by the rate limiter do not extend the user's ban window indefinitely; `Retry-After` is always a positive integer (`>= 1`) reflecting when the next slot opens.
  - Identifier keys containing colons or whitespace are safely normalized/encoded so user input cannot spoof another rate-limit scope.
  - Redis unavailability honors `policy.failureMode` (`'closed'` fails safely without unhandled rejections; `'open'` degrades gracefully with warning logs).
- **Database & Internal Error Leakage Prevention:**
  - Simulated PostgreSQL/Drizzle errors containing `SELECT ...`, constraint names (`users_email_unique`), or Node stack traces must be fully stripped by `sanitizeError` and `handleApiError`.
- **CSRF / Origin Spoofing:**
  - Prefix-spoofed origins (e.g., `https://example.com.evil.com` when `https://example.com` is allowed) MUST be rejected because validation compares parsed `URL.origin` for exact equality, never `startsWith`.
  - Malformed `Origin` or `Referer` headers (e.g., `Origin: null` or invalid URL strings) MUST be rejected with `403`.
- **Text-Only Messaging & Strict Upload Caps:**
  - `sendMessageSchema` strictly rejects attachment/file keys (`attachments`, `file`, `imageUrl`) and whitespace-only bodies.
  - `mediaUploadMetadataSchema` rejects `image/gif` for `AVATAR`, >2 MB for `AVATAR`, >4 MB for `POST_IMAGE`, and non-image MIME types.
- **Cross-Platform Test Isolation:**
  - `pnpm test` (`atool verify P1-S3`) MUST remain 100% deterministic without requiring a live Redis server.
  - `pnpm redis:test:integration` runs real Redis tests against `TEST_REDIS_URL` (failing clearly if `TEST_REDIS_URL` is unset, and using a dedicated test key prefix cleaned up after each test).

## 6. Acceptance Criteria
- [ ] `packages/shared` exposes browser-safe domain constants, Zod validation schemas, Redis keyspace/channel builders, typed realtime event contracts, and error sanitizers at `@repo/shared`, and server-only Redis client, rate limiter, and structured logger at `@repo/shared/server` without bundling `ioredis` into `apps/web` client builds.
- [ ] Shared Redis client factory (`@repo/shared/server`) validates `REDIS_URL` via Zod without leaking credentials, supports both local `redis://` and authenticated TLS `rediss://` connections, provides dedicated Pub/Sub subscriber creation, and validates Pub/Sub payloads against typed Zod contracts.
- [ ] Redis-backed sliding-window rate limiter atomically enforces configurable per-endpoint thresholds, emits `X-RateLimit-*` headers, returns HTTP `429` with accurate integer `Retry-After` headers when exceeded, resets cleanly after the window elapses, and handles Redis failures according to `failureMode`.
- [ ] `packages/shared` Zod schemas enforce all documented caps and rules (5,000-char posts, 4-image max, 4 MB post / 2 MB avatar size & MIME caps excluding GIF avatars, 2,000-char comments, 2,000-char strict text-only messages rejecting attachments, 50-member group cap, `^[a-z0-9_]{3,30}$` username regex).
- [ ] CSRF / origin validator (`apps/web/src/lib/csrf.ts`) allows safe methods and exact same-origin mutations while rejecting cross-origin, prefix-spoofed, malformed, and missing-origin state-changing requests with HTTP `403`.
- [ ] Centralized error sanitizer (`sanitizeError` / `handleApiError`) returns consistent sanitized JSON responses for `AppError`, `ZodError`, and unexpected/DB errors without ever leaking stack traces, SQL queries, constraint names, or credentials, and structured logger redacts secrets/tokens/URL passwords.
- [ ] Automated unit tests verify Redis client/TLS config, sliding-window rate limiter (`429` + `Retry-After`), shared Zod cap schemas, realtime contracts, CSRF origin validation, error sanitizer, and structured logger redaction; `atool verify P1-S3` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) passes cleanly.
- [ ] Live Redis integration test suite (`pnpm redis:test:integration`) is implemented to verify real Redis `PING`, Lua sliding-window rate limiting, and Pub/Sub round-trip delivery against `TEST_REDIS_URL`.
