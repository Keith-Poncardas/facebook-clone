---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-01T17:26:31Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P2-S1 — Better Auth (Email/Password & Google OAuth) & Session Security

## 1. Traceability
- **Roadmap Phase:** `PHASE-2` (*Authentication, Profiles, Theme & App Shell*)
- **Specification ID:** `P2-S1` (`authentication-sessions`)
- **Depends On:** `P1-S2` (`IMPLEMENTED`), `P1-S3` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.1 (Authentication & Onboarding — Better Auth, Email + Password, Google OAuth, Unique URL-Safe Handles, No Email Service in v1)
  - `docs/context/project-context.md` Section 4.12 (SEO — `noindex, nofollow` on `/auth` and authenticated routes)
  - `docs/context/project-context.md` Section 7.1 (Security — Strong Password Hashing, `HttpOnly`/`Secure`/`SameSite=Lax` Cookies, Session Fixation Protection, Brute-Force Rate Limiting, CSRF Protection)
  - `docs/database/architecture.md` Section 2.1 (`users`, `sessions`, `accounts`, `verifications`) and Section 2.7 (`ba:session:<token>`, `rl:<scope>:<key>`)
  - `.agentic/memory/decisions.md` `ADR-002`, `ADR-005`
  - `docs/roadmap/roadmap.yaml` (`P2-S1`)

## 2. Objective & Scope

### Objective
Implement production-grade authentication and session management in `apps/web` using Better Auth backed by the `@repo/db` Drizzle ORM PostgreSQL schema and `@repo/shared/server` Redis secondary session cache—supporting Email + Password and Google OAuth sign-in, automatic unique URL-safe handle generation for OAuth users, Redis brute-force rate limiting, hardened session cookies, reusable server-side session guards, and responsive Sign In / Sign Up flows.

### In Scope
- **Auth Environment Validation (`apps/web/src/lib/auth-env.ts`):**
  - Zod validation for `BETTER_AUTH_SECRET` (required, minimum 32 chars), `BETTER_AUTH_URL` (valid `http(s)` URL defaulting to `NEXT_PUBLIC_APP_URL`), and `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (pair-validated: either both provided to enable Google OAuth or both omitted cleanly in local/test setups), formatted via `formatZodEnvError` without leaking secrets.
- **Better Auth Server & Client Setup (`apps/web/src/lib/auth.ts`, `apps/web/src/lib/auth-client.ts`):**
  - Better Auth configured with the Drizzle adapter targeting `@repo/db` tables (`users`, `sessions`, `accounts`, `verifications`) and RFC 9562 UUIDv7 ID generation (`generateUuidV7()`).
  - Email + Password authentication enabled (`requireEmailVerification: false` per v1 scope; password min 8 / max 128 chars; Better Auth built-in scrypt hashing).
  - Google OAuth 2.0 provider configured when `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` are set.
  - Custom `users.username` field support with Better Auth database hook (`user.create.before`) that:
    - Validates explicit usernames on Email + Password sign-up against `@repo/shared` `usernameSchema` (`^[a-z0-9_]{3,30}$`) and rejects duplicates cleanly.
    - Auto-generates a unique, URL-safe lowercase handle matching `^[a-z0-9_]{3,30}$` for Google OAuth sign-ups (with collision checks against PostgreSQL and bounded random suffix retries).
  - Better Auth `secondaryStorage` backed by `@repo/shared/server` Redis (`REDIS_KEYS.betterAuthSession(key)`) for fast session caching and immediate revocation on sign-out.
  - Hardened session cookie policy (`HttpOnly: true`, `SameSite: 'lax'`, `Secure` in production, 7-day expiry with 24-hour refresh window, `trustedOrigins` restricted to configured app origins).
- **Rate-Limited Auth Route Handler (`apps/web/src/app/api/auth/[...all]/route.ts`):**
  - Mounts Better Auth `GET` and `POST` handlers.
  - Enforces Redis sliding-window rate limiting before Better Auth executes on `POST /api/auth/sign-in/email` (`RATE_LIMIT_POLICIES.authSignIn`) and `POST /api/auth/sign-up/email` (`RATE_LIMIT_POLICIES.authSignUp`), returning HTTP `429` + `Retry-After` + `X-RateLimit-*` via `createRateLimitResponse`.
  - Wraps unexpected errors through `handleApiError` so no stack traces or SQL errors leak.
- **Server-Side Session Guards & Protected Session Endpoint (`apps/web/src/lib/auth-guards.ts`, `apps/web/src/app/api/me/route.ts`):**
  - `getServerSession()` (request-cached via `React.cache`) reading verified session + safe user fields.
  - `requirePageSession(callbackUrl?)` redirecting unauthenticated page requests to `/auth/sign-in?callbackUrl=...` with strict relative-path sanitization (preventing open-redirect attacks).
  - `requireApiSession()` throwing `AppError.unauthorized()` (`401`) for unauthenticated API / Server Action requests.
  - `GET /api/me` returning the authenticated user's safe session profile (`id`, `name`, `username`, `email`, `image`, `themePreference`) or HTTP `401` when unauthenticated (`Cache-Control: no-store`).
- **Responsive Sign-In, Sign-Up & Protected Entry Pages:**
  - `/auth/sign-in` (`apps/web/src/app/auth/sign-in/page.tsx`) and `/auth/sign-up` (`apps/web/src/app/auth/sign-up/page.tsx`) with `noindex, nofollow` metadata, accessible mobile-first and desktop-centered forms (`Input`, `Label`, `Card`, `Button`), client + server validation, rate-limit feedback, and `"Continue with Google"` OAuth action.
  - Protected `/feed` entry page (`apps/web/src/app/feed/page.tsx`) guarded by `requirePageSession('/feed')` with `noindex, nofollow` metadata and working Sign Out control (shell layout & full feed arrive in `P2-S2` & `P3-S3`).
  - Update landing page (`apps/web/src/app/page.tsx`) so Sign In / Sign Up links replace the `P1-S1` disabled placeholder button.
- **Automated Tests:**
  - Unit & component tests (DB/Redis-free, part of `pnpm test` / `atool verify P2-S1`) covering auth env parsing, OAuth auto-handle generation & collision handling, open-redirect callback sanitization, Redis secondary storage wrapper, rate-limited auth route handler (`429` + `Retry-After`), session guards (`401` & redirect), and Sign-In/Sign-Up UI components.
  - Live PostgreSQL + Redis auth integration test suite (`pnpm --filter @repo/web test:integration`) exercising real Email + Password sign-up, hashed password persistence, `HttpOnly`/`SameSite=Lax` cookie attributes, Redis session caching, authenticated `/api/me` (`200`), sign-out session invalidation (PostgreSQL + Redis), post-logout `401`, OAuth auto-handle creation, and live brute-force `429` throttling.
  - Updated Playwright E2E smoke test verifying `/auth/sign-in`, `/auth/sign-up`, and unauthenticated `/feed` → `/auth/sign-in` redirect across desktop and mobile viewports.

### Out of Scope
- Email verification emails or forgot-password email delivery (explicitly deferred beyond v1 in `project-context.md` §4.1).
- Responsive multi-column AppShell navigation, mobile bottom nav/drawer, and Light/Dark theme switcher (`P2-S2`).
- Cloudinary avatar uploads (`P2-S3`), `/u/[username]` profile pages, username change 30-day cooldown UI, password change UI, and hybrid account deletion (`P2-S4`).
- Short-lived signed WebSocket auth token minting `/api/realtime/token` (`P5-S1`).

## 3. Functional Requirements

### 3.1 Auth Environment Validation & Google OAuth Configuration
1. `parseAuthEnv(rawEnv)` validates:
   - `BETTER_AUTH_SECRET`: required string, trimmed length `>= 32` characters.
   - `BETTER_AUTH_URL`: optional valid `http://` or `https://` URL (falls back to `NEXT_PUBLIC_APP_URL`).
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: optional, but MUST be provided together (setting only one fails fast with a clear Zod error).
2. `isGoogleOAuthConfigured(authEnv)` returns `true` only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are non-empty.

### 3.2 Better Auth Configuration, Drizzle Adapter & UUIDv7 IDs
1. Configure Better Auth with `drizzleAdapter(getDb(), { provider: 'pg', schema: { user: users, session: sessions, account: accounts, verification: verifications } })`.
2. Override Better Auth ID generation to emit RFC 9562 UUIDv7 strings (`generateUuidV7()` from `@repo/db`) for all models so every `id` satisfies PostgreSQL native `uuid` columns.
3. Map Better Auth `user.additionalFields` for `username` (`string`, required for email sign-up, returned on session), `themePreference` (`string`, default `'system'`), and `bio` (`string`, optional).
4. Enable `emailAndPassword` with `minPasswordLength: 8`, `maxPasswordLength: 128`, `requireEmailVerification: false`, and `autoSignIn: true`.
5. Configure `socialProviders.google` with `clientId` and `clientSecret` when configured.

### 3.3 Unique URL-Safe Username Generation & Enforcement
1. Implement pure + DB-aware handle generator (`normalizeUsernameBase(input)` & `generateUniqueUsername(seed, existsFn)`):
   - Lowercases input (preferring display name, falling back to email local-part or `'user'`), replaces non-`[a-z0-9_]` runs with `_`, trims leading/trailing `_`, collapses repeated `_`, pads to minimum 3 chars (e.g. `user_...`), and truncates base so final handle stays within `3..30` chars matching `^[a-z0-9_]{3,30}$`.
   - Checks availability via `existsFn(candidate)`. On collision, appends `_<4-6 hex/digit random suffix>` (truncating base if needed to stay `<= 30` chars) and retries up to a bounded limit (e.g., 10 attempts) before falling back to `user_<random>`.
2. In Better Auth's `databaseHooks.user.create.before`:
   - If `user.username` is provided (Email + Password sign-up): trim/validate against `usernameSchema`; reject invalid format or already-taken username with a clear user-facing error (`400` / `409`).
   - If `user.username` is absent/empty (Google OAuth first sign-in): generate and assign a unique valid handle via `generateUniqueUsername`.

### 3.4 Redis Secondary Session Cache & Cookie Security
1. Implement `createBetterAuthRedisStorage(redis)` conforming to Better Auth's `SecondaryStorage` interface (`get`, `set`, `delete`) keyed via `REDIS_KEYS.betterAuthSession(key)`:
   - `set(key, value, ttl)` stores JSON string with `EX ttl` when `ttl > 0`.
   - `delete(key)` removes the Redis key immediately (ensuring instant cache eviction on logout or session revocation).
   - Logs Redis transient failures via `@repo/shared/server` `createLogger('auth-cache')` without leaking tokens.
2. Configure session & cookie options:
   - `session.expiresIn = 60 * 60 * 24 * 7` (7 days), `session.updateAge = 60 * 60 * 24` (24 hours).
   - `session.storeSessionInDatabase = true` (PostgreSQL `sessions` remains authoritative alongside Redis secondary cache).
   - Cookies MUST carry `HttpOnly`, `SameSite=Lax`, and `Secure` in production (`NODE_ENV === 'production'`).
   - `trustedOrigins` restricted to `[BETTER_AUTH_URL, NEXT_PUBLIC_APP_URL]` (deduplicated).

### 3.5 Auth Rate Limiting & Brute-Force Protection
1. Wrap Better Auth's route handler in `apps/web/src/app/api/auth/[...all]/route.ts`:
   - On `POST` to `/api/auth/sign-in/email`: enforce `checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.authSignIn, getClientIp(request))`. If denied, return `createRateLimitResponse(result)` (`429` + `Retry-After` + `X-RateLimit-*`) without invoking Better Auth.
   - On `POST` to `/api/auth/sign-up/email`: enforce `checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.authSignUp, getClientIp(request))`. If denied, return `createRateLimitResponse(result)`.
2. Invalid login attempts return a generic error message (`"Invalid email or password"`) without revealing whether an email is registered.

### 3.6 Server-Side Session Guards & Callback Sanitization
1. `sanitizeCallbackUrl(rawUrl, fallback = '/feed')`:
   - Accepts only relative paths starting with a single `/` (and NOT `//`, `/\`, or scheme URLs like `https://...` or `javascript:...`). Returns `fallback` otherwise.
2. `getServerSession()` (wrapped in `React.cache`): invokes `auth.api.getSession({ headers: await headers() })` and returns `{ session, user } | null`.
3. `requirePageSession(callbackUrl = '/feed')`: returns active `{ session, user }` or calls `redirect('/auth/sign-in?callbackUrl=' + encodeURIComponent(safeCallback))`.
4. `requireApiSession(requestHeaders?)`: returns active `{ session, user }` or throws `AppError.unauthorized('Authentication required.')`.
5. `GET /api/me`: calls `requireApiSession()` inside `try/catch` with `handleApiError`, returning `{ user: { id, name, username, email, image, themePreference } }` with `Cache-Control: no-store`, or sanitized `401` JSON when unauthenticated.

### 3.7 Responsive Auth Pages & Accessibility
1. **`/auth/sign-in`:**
   - Mobile-first single-column layout (`min-h-screen`, touch-friendly inputs/buttons >= 44px height, zero horizontal overflow at `375px`) and clean centered card on desktop.
   - Fields: Email (`type="email"`, `autoComplete="email"`), Password (`type="password"`, `autoComplete="current-password"`).
   - Displays inline validation messages, server/rate-limit errors in a `role="alert"` banner, loading/disabled submit state, `"Continue with Google"` button (when Google OAuth is enabled), and link to `/auth/sign-up`.
   - Already-authenticated users visiting `/auth/sign-in` are redirected server-side to `sanitizeCallbackUrl(searchParams.callbackUrl, '/feed')`.
2. **`/auth/sign-up`:**
   - Fields: Display Name (`autoComplete="name"`), Username (`pattern="^[a-z0-9_]{3,30}$"`, helper hint), Email (`autoComplete="email"`), Password (`autoComplete="new-password"`, min 8 chars).
   - Validates client-side with `@repo/shared` `signUpSchema` before calling Better Auth `authClient.signUp.email(...)`, redirects to `/feed` on success.
   - Displays `"Continue with Google"` button (when enabled) and link to `/auth/sign-in`.
   - Already-authenticated users visiting `/auth/sign-up` are redirected server-side to `/feed`.
3. **`/feed` (Protected Entry Placeholder):**
   - Server Component guarded by `requirePageSession('/feed')` displaying authenticated user's name/username and a working Sign Out button (`authClient.signOut` → redirects to `/auth/sign-in`).
4. All `/auth/*` and `/feed` pages set `metadata.robots = { index: false, follow: false }`.

## 4. Data & Interface Contracts

### 4.1 Database Tables Used (No Schema Migration Required)
Uses existing `P1-S2` Drizzle tables in `packages/db/src/schema/auth.ts`:
- `users` (`id`, `name`, `email`, `email_verified`, `username`, `image`, `bio`, `theme_preference`, `created_at`, `updated_at`)
- `sessions` (`id`, `user_id`, `token`, `expires_at`, `ip_address`, `user_agent`, `created_at`, `updated_at`)
- `accounts` (`id`, `user_id`, `account_id`, `provider_id`, `access_token`, `refresh_token`, `id_token`, `access_token_expires_at`, `refresh_token_expires_at`, `scope`, `password`, `created_at`, `updated_at`)
- `verifications` (`id`, `identifier`, `value`, `expires_at`, `created_at`, `updated_at`)

### 4.2 Redis Keys Used
- `ba:session:<token>` (`REDIS_KEYS.betterAuthSession`) — Better Auth secondary session cache (TTL = session expiry, deleted immediately on sign-out).
- `rl:auth%3Asignin:<ip>` & `rl:auth%3Asignup:<ip>` (`RATE_LIMIT_POLICIES.authSignIn` / `authSignUp`) — Brute-force rate-limit windows.

### 4.3 HTTP Endpoints & Routes
- `GET|POST /api/auth/[...all]` — Better Auth endpoints (`/sign-up/email`, `/sign-in/email`, `/sign-in/social`, `/callback/google`, `/sign-out`, `/get-session`), wrapped with Redis rate limiting on credential sign-in/sign-up.
- `GET /api/me` — Protected JSON endpoint returning authenticated user summary (`200`) or sanitized `401 UNAUTHORIZED` (`Cache-Control: no-store`).
- `/auth/sign-in`, `/auth/sign-up`, `/feed` — App Router pages (`noindex, nofollow`).

## 5. Edge Cases, Error Handling & Security
- **Password Storage:** Passwords are NEVER stored or logged in plaintext; Better Auth hashes credentials with salted scrypt in `accounts.password`.
- **Account Enumeration Resistance:** Failed Email + Password sign-in returns a generic `"Invalid email or password"` error regardless of whether the email exists.
- **Session Fixation & Revocation:** Better Auth issues a fresh high-entropy session token on every sign-in and deletes both the PostgreSQL `sessions` row and Redis `ba:session:<token>` key immediately on sign-out.
- **Open Redirect Prevention:** `callbackUrl` query parameters on `/auth/sign-in` are strictly sanitized via `sanitizeCallbackUrl` to disallow external origins (`https://...`, `//evil.com`, `javascript:...`).
- **Username Uniqueness Race:** Even if two concurrent OAuth sign-ups derive the same candidate handle, PostgreSQL's `UNIQUE (username)` constraint plus bounded retry generation ensures unique valid handles matching `users_username_format_check`.
- **Rate Limiter Failure Mode:** `authSignIn` and `authSignUp` use `failureMode: 'closed'`, returning sanitized `503 SERVICE_UNAVAILABLE` if Redis is unreachable rather than silently disabling brute-force protection.
- **Cookie Flags:** `HttpOnly` prevents JS `document.cookie` theft; `SameSite=Lax` allows top-level Google OAuth redirect callbacks while mitigating CSRF; `Secure` is enforced in production.

## 6. Acceptance Criteria
- [ ] Better Auth is configured in `apps/web` with the `@repo/db` Drizzle adapter (using UUIDv7 IDs for `users`, `sessions`, `accounts`, `verifications`) and `@repo/shared/server` Redis `secondaryStorage` (`ba:session:*`), with `HttpOnly` and `SameSite=Lax` cookies (`Secure` in production).
- [ ] Users can register, sign in, and sign out with Email + Password: passwords are stored hashed (never plaintext), sign-in sets `HttpOnly`/`SameSite=Lax` session cookies and caches the session in Redis, and sign-out immediately revokes the session in both PostgreSQL and Redis.
- [ ] Google OAuth provider is wired cleanly via Better Auth, and first-time OAuth user creation automatically generates a unique URL-safe handle matching `^[a-z0-9_]{3,30}$` (handling special characters, short names, and collisions deterministically).
- [ ] Server-side session guards (`getServerSession`, `requirePageSession`, `requireApiSession`) enforce authentication: unauthenticated requests to protected APIs (`/api/me`) return sanitized HTTP `401`, and unauthenticated visits to protected pages (`/feed`) redirect cleanly to `/auth/sign-in` with open-redirect-safe `callbackUrl` handling.
- [ ] Brute-force login and registration attempts on `/api/auth/sign-in/email` and `/api/auth/sign-up/email` are throttled via the `@repo/shared/server` Redis sliding-window rate limiter, returning HTTP `429` with `Retry-After` and `X-RateLimit-*` headers.
- [ ] Responsive, accessible `/auth/sign-in` and `/auth/sign-up` pages render cleanly across mobile and desktop viewports with `noindex, nofollow` metadata, inline validation, sanitized error alerts, and `"Continue with Google"` support.
- [ ] Automated unit, component, live PostgreSQL+Redis integration, and Playwright E2E tests verify auth happy paths, brute-force rate limiting, session invalidation, OAuth handle generation, and unauthorized access; `atool verify P2-S1` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) passes cleanly.
