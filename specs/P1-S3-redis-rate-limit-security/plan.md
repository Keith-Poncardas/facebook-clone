# Implementation Plan: P1-S3 — Redis Client, Rate Limiter & Shared Security Utilities

## 1. Technical Approach

### Architectural Boundaries
1. **Strict Browser vs. Server Entrypoint Split in `@repo/shared`:**
   - **`@repo/shared` (root `.` → `packages/shared/src/index.ts`):** Pure TypeScript + `zod` only. Zero Node.js built-ins and zero `ioredis` imports so `apps/web` Client Components can safely import constants, Zod validation schemas, Redis keyspace/channel names, realtime event types, and error contracts without bloating or breaking client bundles.
   - **`@repo/shared/server` (subpath `./server` → `packages/shared/src/server/index.ts`):** Node/server-only utilities shared by both `apps/web` (Route Handlers, Server Actions, Better Auth cache) and `apps/realtime` (Pub/Sub subscriber, presence):
     - `ioredis`-based TLS-capable Redis client factory & Pub/Sub helpers
     - Atomic Lua sliding-window rate limiter
     - Secret/PII-redacting structured JSON logger
   - Add `serverExternalPackages: ['ioredis']` in `apps/web/next.config.ts` so Next.js treats `ioredis` as a native Node server dependency without bundling it.
   - Update Vitest `resolve.alias` in `apps/web/vitest.config.ts` and `apps/realtime/vitest.config.ts` to use ordered/exact array entries (`@repo/shared/server` matched before `@repo/shared`) so Vitest resolves both subpaths directly to TypeScript source without prefix collision or requiring a prior build.

2. **Redis Client & Typed Pub/Sub (`@repo/shared/server`):**
   - Use `ioredis` (latest stable 5.x) because it natively supports `redis://` (local dev) and `rediss://` (managed TLS production Redis such as Upstash / Redis Cloud / Railway / Fly), `duplicate()` for dedicated Pub/Sub subscriber connections, and custom Lua `eval()` scripts for atomic rate limiting.
   - `parseRedisEnv(rawEnv)` / `getRedisEnv()` validates `REDIS_URL` (`redis:` or `rediss:` protocol) using `formatZodEnvError('@repo/shared:redis', error)` without ever echoing credentials.
   - `redactRedisUrl(url)` strips userinfo (`user:password@`) before logging; `isTlsRedisUrl(url)` detects `rediss:` and configures `tls: { rejectUnauthorized: true }` by default (overridable via options).
   - `getRedisClient()` stores a `globalThis`-cached singleton (safe across Next.js dev HMR, matching `packages/db/src/client.ts`); `createRedisSubscriber()` instantiates a dedicated subscriber connection; `closeRedisClients()` gracefully shuts down managed instances.
   - `publishRealtimeEvent` and `subscribeRealtimeEvent` validate payloads against the channel's Zod schema (`REALTIME_CHANNEL_SCHEMAS[channel]`) so malformed events are rejected on publish and safely logged/dropped on receive.

3. **Atomic Sliding-Window Rate Limiter (`@repo/shared/server`):**
   - Implement a single Redis Lua script (`SLIDING_WINDOW_LUA`) operating on a sorted set at `rl:<scope>:<encodedIdentifier>`:
     1. `ZREMRANGEBYSCORE key -inf (nowMs - windowMs)` — prune expired timestamps.
     2. `ZCARD key` — count active requests in the sliding window.
     3. If `count >= limit`: read oldest timestamp via `ZRANGE key 0 0 WITHSCORES`, compute `retryAfterMs = max(1000, oldestMs + windowMs - nowMs)`, and return `{ 0, 0, oldestMs + windowMs, retryAfterMs }` without inserting a new member (so rejected requests cannot extend the throttle window indefinitely).
     4. Else: `ZADD key nowMs member`, `PEXPIRE key windowMs`, and return `{ 1, limit - count - 1, nowMs + windowMs, 0 }`.
   - Accept a minimal `RateLimitRedisEvaluator` interface (`eval(script, numKeys, ...args)`) so unit tests run an exact in-memory sliding-window evaluator with injectable clock (`now: () => number`) to test thresholds, exact `Retry-After` calculations, window rollover, concurrent boundary enforcement, and `closed` vs `open` failure modes without needing a live Redis process.
   - Sanitize rate-limit identifiers via `encodeURIComponent` so colons or spaces in IPs/emails/usernames cannot spoof another keyspace scope.
   - Export preset policies (`RATE_LIMIT_POLICIES`) for auth sign-in/sign-up, uploads, posts, comments, friend requests, messaging, username changes, and realtime token minting.

4. **Shared Domain Constants, Zod Validation Schemas & Realtime Event Contracts (`@repo/shared`):**
   - Centralize all caps and enums from `project-context.md` §4 and `database/architecture.md` into `constants.ts` and `redis-keys.ts` (`REDIS_CHANNELS`, `REDIS_KEYS`, `REDIS_TTLS`, `SOCKET_ROOMS`).
   - Group Zod schemas cleanly under `packages/shared/src/schemas/` (`common.ts`, `auth.ts`, `media.ts`, `post.ts`, `comment.ts`, `messaging.ts`, `search.ts`, `index.ts`):
     - `sendMessageSchema` uses `.strict()` so unexpected attachment/file keys fail validation immediately (enforcing text-only messaging).
     - `mediaUploadMetadataSchema` uses `z.discriminatedUnion('purpose', ...)` to enforce `<= 4 MB` + JPEG/PNG/WebP/GIF for `POST_IMAGE` and `<= 2 MB` + JPEG/PNG/WebP (no GIF) for `AVATAR`.
     - `createPostSchema` enforces `<= 5,000` chars, `<= 4` unique media asset UUIDs, and non-empty content/media/share invariant via `.superRefine(...)`.
   - Define typed Zod schemas for all 4 Redis Pub/Sub channels plus Socket.IO typing & presence payloads in `packages/shared/src/realtime.ts`.

5. **Sanitized Error Handling, Structured Logger & CSRF Origin Protection:**
   - `@repo/shared` exports `ERROR_CODES`, `AppError` (with convenience factories like `AppError.badRequest`, `AppError.unauthorized`, `AppError.forbidden`, `AppError.notFound`, `AppError.conflict`, `AppError.rateLimited`, `AppError.serviceUnavailable`), and pure `sanitizeError(error)`:
     - `AppError` → structured safe status/code/message/details/headers.
     - `ZodError` → `400 VALIDATION_ERROR` with `{ path, message }` issues only (never echoing raw submitted inputs).
     - Any unknown error (including Drizzle/PostgreSQL errors carrying `query`, `detail`, `constraint`, `table`, `schema`, `ioredis` errors, or generic `Error` with stack traces) → `500 INTERNAL_SERVER_ERROR` with `"An unexpected error occurred."` and zero leaked internals.
   - `@repo/shared/server` exports `createLogger(service)` emitting newline-delimited JSON with recursive key redaction (`password`, `secret`, `token`, `authorization`, `cookie`, `apikey`, `api_key`, `credential`, `privatekey`, `sessiontoken`) and embedded URL credential scrubbing (`protocol://***@host`).
   - `apps/web/src/lib/csrf.ts` implements `validateRequestOrigin(request, allowedOrigins)`, `assertSameOrigin(request, allowedOrigins?)`, and `getClientIp(request)`:
     - Allows safe methods (`GET`, `HEAD`, `OPTIONS`).
     - Compares parsed `URL.origin` for exact equality (preventing `https://example.com.evil.com` prefix spoofing), rejecting `Origin: null`, malformed URLs, or missing `Origin` + `Referer` on state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) with `AppError.forbidden('Cross-origin request rejected.')`.
   - `apps/web/src/lib/api-error.ts` implements `createErrorResponse`, `createRateLimitResponse`, and `handleApiError` using standard `NextResponse.json` with `Cache-Control: no-store` and structured server-side logging via `createLogger('web-api')`.

6. **Backward Compatibility & Incremental Env Strategy:**
   - Preserve existing `@repo/shared` exports (`APP_NAME`, `NODE_ENV_VALUES`, `NodeEnv`, `formatZodEnvError`) untouched.
   - Keep `apps/web/src/lib/env.ts` and `apps/realtime/src/env.ts` decoupled from `REDIS_URL` until `P2-S1` / `P5-S1` wire Redis into runtime routes (consistent with `P1-S2`'s incremental env validation convention).

---

## 2. Planned File Changes

### Create
- `packages/shared/src/redis-keys.ts` — Canonical `REDIS_CHANNELS`, `REDIS_KEYS`, `REDIS_TTLS`, and `SOCKET_ROOMS` builders matching `docs/database/architecture.md` §2.7
- `packages/shared/src/errors.ts` — `ERROR_CODES`, `ErrorCode`, `ApiErrorBody`, `AppError`, and pure `sanitizeError`
- `packages/shared/src/realtime.ts` — Typed Zod schemas & channel schema map for `rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`, typing indicators, and presence events
- `packages/shared/src/schemas/common.ts` — `uuidSchema`, `cursorPaginationSchema`, trimmed non-empty string helpers
- `packages/shared/src/schemas/auth.ts` — `usernameSchema`, `displayNameSchema`, `bioSchema`, `emailSchema`, `passwordSchema`, `themePreferenceSchema`, `signUpSchema`, `signInSchema`, `updateProfileSchema`, `changePasswordSchema`
- `packages/shared/src/schemas/media.ts` — Discriminated `mediaUploadMetadataSchema` enforcing 4 MB post (JPEG/PNG/WebP/GIF) and 2 MB avatar (JPEG/PNG/WebP, no GIF) rules
- `packages/shared/src/schemas/post.ts` — `postVisibilitySchema`, `createPostSchema`, `editPostSchema`, `sharePostSchema`
- `packages/shared/src/schemas/comment.ts` — `createCommentSchema`, `editCommentSchema`, `toggleRepliesDisabledSchema`
- `packages/shared/src/schemas/messaging.ts` — Strict text-only `sendMessageSchema`, `createDirectConversationSchema`, `createGroupConversationSchema`, `renameGroupSchema`, `addGroupMembersSchema`
- `packages/shared/src/schemas/search.ts` — `searchQuerySchema`
- `packages/shared/src/schemas/index.ts` — Barrel re-exporting all browser-safe validation schemas
- `packages/shared/src/server/logger.ts` — Secret- and URL-credential-redacting structured JSON logger (`createLogger`, `redactSensitiveData`, `redactUrlCredentials`)
- `packages/shared/src/server/redis-env.ts` — `parseRedisEnv`, `getRedisEnv`, `isTlsRedisUrl`, `redactRedisUrl`
- `packages/shared/src/server/redis-client.ts` — `ioredis` TLS-capable client factory (`createRedisClient`, `getRedisClient`, `createRedisSubscriber`, `pingRedis`, `closeRedisClients`, `publishRealtimeEvent`, `subscribeRealtimeEvent`)
- `packages/shared/src/server/rate-limiter.ts` — Atomic Lua sliding-window rate limiter (`SLIDING_WINDOW_LUA`, `RATE_LIMIT_POLICIES`, `checkRateLimit`, `createRateLimiter`, `buildRateLimitHeaders`, `RateLimitPolicy`, `RateLimitResult`)
- `packages/shared/src/server/index.ts` — Server-only barrel export (`@repo/shared/server`)
- `packages/shared/vitest.integration.config.ts` — Isolated Vitest config for live Redis integration tests (`*.integration.test.ts`)
- `packages/shared/src/__tests__/schemas.test.ts` — Unit tests for domain constants, Zod caps, strict text-only messaging, avatar/post media limits, username regex, and realtime event schemas
- `packages/shared/src/__tests__/errors.test.ts` — Unit tests for `AppError`, `ZodError` sanitization, and stripping of simulated PostgreSQL/Drizzle & stack-trace errors
- `packages/shared/src/__tests__/redis-client.test.ts` — Unit tests for `parseRedisEnv`, TLS detection, URL credential redaction, `createRedisClient` options, and Zod-validated Pub/Sub helpers
- `packages/shared/src/__tests__/rate-limiter.test.ts` — Unit tests for sliding-window rate limiting (`429` + `Retry-After` + `X-RateLimit-*` + window expiry + identifier normalization + `closed`/`open` failure modes)
- `packages/shared/src/__tests__/logger.test.ts` — Unit tests for structured JSON logging, recursive secret redaction, and URL credential scrubbing
- `packages/shared/src/__tests__/redis.integration.test.ts` — Live Redis integration tests (`PING`, real Lua sliding-window rate limiter, real Pub/Sub publish/subscribe delivery) against `TEST_REDIS_URL`
- `apps/web/src/lib/csrf.ts` — `validateRequestOrigin`, `assertSameOrigin`, `getClientIp`
- `apps/web/src/lib/api-error.ts` — `createErrorResponse`, `createRateLimitResponse`, `handleApiError`
- `apps/web/src/__tests__/csrf.test.ts` — Unit tests for safe methods, exact same-origin, Referer fallback, cross-origin, prefix spoofing, `Origin: null`, missing headers, and IP extraction
- `apps/web/src/__tests__/api-error.test.ts` — Unit tests for `handleApiError` (`AppError`, `ZodError`, simulated Postgres/Drizzle error with SQL & stack trace) and `createRateLimitResponse` (`429`, `Retry-After`, `X-RateLimit-*`, `Cache-Control: no-store`)

### Modify
- `packages/shared/package.json` — Add `ioredis` dependency, `dotenv` devDependency (for integration test env loading), `./server` subpath export in `exports`, and `test:integration` script
- `packages/shared/src/constants.ts` — Expand with all authoritative domain constants, limits, MIME allowlists, and canonical enum value tuples
- `packages/shared/src/index.ts` — Export constants, `redis-keys`, `errors`, `realtime`, `schemas`, and `formatZodEnvError` (strictly browser-safe)
- `packages/shared/vitest.config.ts` — Exclude `src/**/*.integration.test.ts` from default Redis-free `pnpm test`
- `apps/web/next.config.ts` — Add `serverExternalPackages: ['ioredis']`
- `apps/web/vitest.config.ts` — Use ordered array `resolve.alias` mapping `@repo/shared/server` before `@repo/shared`
- `apps/realtime/vitest.config.ts` — Use ordered array `resolve.alias` mapping `@repo/shared/server` before `@repo/shared`
- `package.json` (root) — Add `"redis:test:integration": "pnpm --filter @repo/shared test:integration"` script
- `.env.example` — Document `TEST_REDIS_URL` under the `P1-S3` Redis section

---

## 3. Data & Migration Plan
- **PostgreSQL Schema Changes:** None. (`P1-S2` already implements all 15 relational tables.)
- **Redis Ephemeral Keyspace:** Implements typed key builders and Pub/Sub channel contracts matching `docs/database/architecture.md` Section 2.7 (`rt:events:message`, `rt:events:notification`, `rt:control:evict`, `rt:control:disconnect`, `presence:user:<userId>`, `rl:<scope>:<key>`, `cache:unread:notif:<userId>`, `cache:profile:<username>`, `ba:session:<token>`). No persistent data migration required.

---

## 4. Verification & Test Strategy

| Acceptance Criterion (`spec.md` §6) | Automated Verification |
|---|---|
| 1. `@repo/shared` browser-safe root vs `@repo/shared/server` split without bundling `ioredis` in client builds | `packages/shared/src/__tests__/schemas.test.ts`, `pnpm --filter @repo/shared build`, `pnpm --filter @repo/web build` (Next.js production build) |
| 2. Redis client factory validates `REDIS_URL`, supports local `redis://` & TLS `rediss://`, dedicated Pub/Sub subscriber, Zod-validated Pub/Sub | `packages/shared/src/__tests__/redis-client.test.ts` + `packages/shared/src/__tests__/redis.integration.test.ts` |
| 3. Atomic sliding-window rate limiter enforces thresholds, emits `X-RateLimit-*` & `429` + `Retry-After`, resets after window, honors `failureMode` | `packages/shared/src/__tests__/rate-limiter.test.ts`, `apps/web/src/__tests__/api-error.test.ts`, `packages/shared/src/__tests__/redis.integration.test.ts` |
| 4. Shared Zod schemas enforce all domain caps (5,000-char posts, 4 images, 4 MB/2 MB MIME rules, 2,000-char comments & strict text-only messages, 50-member group, username regex) | `packages/shared/src/__tests__/schemas.test.ts` |
| 5. CSRF/origin validator allows safe methods & exact same-origin while rejecting cross-origin, prefix-spoofed, malformed, and missing origins with `403` | `apps/web/src/__tests__/csrf.test.ts` |
| 6. Sanitized error handler strips stack traces & SQL/DB errors; structured logger redacts secrets & URL credentials | `packages/shared/src/__tests__/errors.test.ts`, `packages/shared/src/__tests__/logger.test.ts`, `apps/web/src/__tests__/api-error.test.ts` |
| 7. All unit tests, lint, typecheck, and builds pass via `atool verify P1-S3` | `atool verify P1-S3 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) |
| 8. Live Redis integration suite implemented and runnable via `pnpm redis:test:integration` | `packages/shared/src/__tests__/redis.integration.test.ts` (executed against live `TEST_REDIS_URL` if provided, and verified via typecheck/lint/config) |
