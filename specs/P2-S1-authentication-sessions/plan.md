# Implementation Plan: P2-S1 — Better Auth (Email/Password & Google OAuth) & Session Security

## 1. Technical Approach

### Architectural Decisions & Module Boundaries
1. **Lazy-Initialized Better Auth Instance (`apps/web/src/lib/auth.ts`):**
   - Install `better-auth` (latest stable 1.x) in `apps/web` (`@repo/web`). Add `serverExternalPackages: ['ioredis', 'pg']` if needed in `apps/web/next.config.ts`.
   - Instantiate Better Auth lazily via `createAuth(deps?)` and an HMR-safe singleton `getAuth()` (`globalThis.__repoBetterAuth`) instead of eager module-level initialization. This guarantees `pnpm build` (Next.js production build & route collection) succeeds cleanly even when runtime credentials (`BETTER_AUTH_SECRET`, `DATABASE_URL`, `REDIS_URL`) are absent at build time, AND enables clean dependency injection for live integration tests against `TEST_DATABASE_URL` + `TEST_REDIS_URL`.
   - Use Better Auth's `drizzleAdapter(db, { provider: 'pg', schema: { user: users, session: sessions, account: accounts, verification: verifications } })` with `advanced.database.generateId = () => generateUuidV7()` so every primary key across all 4 auth tables is a valid PostgreSQL `uuid` (RFC 9562 UUIDv7).
   - Enable `emailAndPassword: { enabled: true, requireEmailVerification: false, minPasswordLength: 8, maxPasswordLength: 128, autoSignIn: true }` (no email vendor in v1; scrypt hashing built in).
   - Wire `socialProviders.google` dynamically only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are present (validated as an optional pair in `apps/web/src/lib/auth-env.ts`).
   - Add Next.js `nextCookies()` plugin from `better-auth/next-js` so Server Actions / server-side auth calls propagate `Set-Cookie` headers properly.
   - Cookie security: `HttpOnly: true`, `SameSite: 'lax'`, `useSecureCookies: authUrl.startsWith('https://')` (always `Secure` on production HTTPS origins such as Vercel, while allowing `next start` local Playwright tests on `http://127.0.0.1:3000` to set/clear session cookies cleanly).
   - `session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, storeSessionInDatabase: true }` with `trustedOrigins` deduplicated from `[BETTER_AUTH_URL, NEXT_PUBLIC_APP_URL]`.

2. **Redis Secondary Session Storage (`apps/web/src/lib/auth-storage.ts`):**
   - Implement `createBetterAuthRedisStorage(redis, logger?)` conforming to Better Auth's `SecondaryStorage` interface (`get`, `set`, `delete`), mapping keys through `REDIS_KEYS.betterAuthSession(key)` (`ba:session:<key>`):
     - `get(key)`: reads cached JSON string from Redis (returning `null` on miss or logging & returning `null` on transient Redis error so PostgreSQL `sessions` remains authoritative).
     - `set(key, value, ttl)`: writes `SET key value EX ttl` (or `SET key value` if no TTL).
     - `delete(key)`: deletes `DEL key` immediately on sign-out/revocation.

3. **Auto-Generated Unique URL-Safe Handles (`apps/web/src/lib/username.ts`):**
   - Pure + DB-injectable utilities:
     - `normalizeUsernameBase(seed: { name?: string | null; email?: string | null })`: lowercases preferred source (`name` then email local-part then `'user'`), replaces non-`[a-z0-9_]` runs with `_`, trims/collapses `_`, ensures min length `>= 3` (prefixing `user_` when needed), and caps length `<= 30`.
     - `generateUniqueUsername(seed, isTaken)`: tests normalized base first; on collision appends `_<4-6 hex chars>` (truncating base so total stays `<= 30` chars) for up to 10 attempts, then falls back to `user_<8 hex chars>`, always guaranteeing `USERNAME_REGEX.test(result)`.
   - Wired into Better Auth `databaseHooks.user.create.before`:
     - When `user.username` is provided (Email + Password sign-up): validates against `@repo/shared` `usernameSchema` and checks `users.username` uniqueness in PostgreSQL, throwing `APIError('BAD_REQUEST' | 'CONFLICT')` on invalid format or duplicate username.
     - When `user.username` is missing/empty (Google OAuth first-time sign-in): calls `generateUniqueUsername({ name: user.name, email: user.email }, checkUsernameTaken)` and injects the generated handle before DB insert.

4. **Rate-Limited Auth Catch-All Route (`apps/web/src/app/api/auth/[...all]/route.ts`):**
   - Export pure factory `createAuthRouteHandlers(deps)` (making route-level rate limiting unit-testable without live DB/Redis) plus Next.js `GET` and `POST` exports.
   - Before delegating `POST` requests to Better Auth:
     - `/api/auth/sign-in/email` → enforce `checkRateLimit(redis, RATE_LIMIT_POLICIES.authSignIn, getClientIp(request))`.
     - `/api/auth/sign-up/email` → enforce `checkRateLimit(redis, RATE_LIMIT_POLICIES.authSignUp, getClientIp(request))`.
     - When denied, immediately return `createRateLimitResponse(result)` (`429` + `Retry-After` + `X-RateLimit-*` + `Cache-Control: no-store`).
   - Catch any unexpected errors via `handleApiError(error, { route: '/api/auth', method })`.

5. **Server-Side Session Guards & Protected Session Endpoint:**
   - `apps/web/src/lib/auth-guards.ts`:
     - `sanitizeCallbackUrl(rawUrl, fallback = '/feed')` — strict relative-path check rejecting `//`, `/\`, `http:`, `https:`, `javascript:`, etc.
     - `getServerSession()` — wrapped in `React.cache`, returns typed `{ session, user } | null` (including `username`, `themePreference`, `bio`).
     - `requirePageSession(callbackUrl = '/feed')` — redirects unauthenticated visitors to `/auth/sign-in?callbackUrl=...` using Next.js `redirect`.
     - `requireApiSession(requestHeaders?)` — throws `AppError.unauthorized('Authentication required.')` when unauthenticated.
   - `apps/web/src/app/api/me/route.ts`:
     - `GET /api/me` invokes `requireApiSession()` inside `try/catch` with `handleApiError`, returning `{ user: { id, name, username, email, image, themePreference } }` with `Cache-Control: no-store`, or sanitized `401` JSON.

6. **Responsive Auth UI & Shared Primitives (`apps/web/src/components/` & `apps/web/src/app/`):**
   - Add accessible `shadcn/ui` primitives matching existing Tailwind v4 CSS tokens (`apps/web/src/app/globals.css`): `Input` (`components/ui/input.tsx`), `Label` (`components/ui/label.tsx`), `Card` (`components/ui/card.tsx`).
   - Add `apps/web/src/lib/auth-client.ts` (`createAuthClient` from `better-auth/react` with `inferAdditionalFields` for `username`, `themePreference`, `bio`).
   - Build responsive, touch-friendly components in `apps/web/src/components/auth/`:
     - `SignInForm` (`sign-in-form.tsx`): Email + Password form validated with `signInSchema`, inline errors, `role="alert"` banner (handling generic invalid-credential messages and `429` retry guidance), loading state, optional `"Continue with Google"` button (`googleEnabled` prop passed from Server Component).
     - `SignUpForm` (`sign-up-form.tsx`): Display Name, Username (with `^[a-z0-9_]{3,30}$` hint), Email, Password validated with `signUpSchema`, `role="alert"` error banner, loading state, optional `"Continue with Google"` button.
     - `SignOutButton` (`sign-out-button.tsx`): calls `authClient.signOut()` and navigates/refreshes to `/auth/sign-in`.
   - Pages:
     - `apps/web/src/app/auth/sign-in/page.tsx` (`robots: { index: false, follow: false }`, redirects authenticated users to `sanitizeCallbackUrl(searchParams.callbackUrl, '/feed')`).
     - `apps/web/src/app/auth/sign-up/page.tsx` (`robots: { index: false, follow: false }`, redirects authenticated users to `/feed`).
     - `apps/web/src/app/feed/page.tsx` (`robots: { index: false, follow: false }`, guarded by `requirePageSession('/feed')`, displays signed-in user summary + `SignOutButton`).
     - Update `apps/web/src/app/page.tsx` to replace the disabled `"Sign In (Coming in P2-S1)"` placeholder with live Sign In and Create Account links while preserving `"Check API Health"` for `P1-S1` smoke test compatibility.

7. **Root `.env` Loading in Monorepo (`apps/web`):**
   - Load workspace-root `.env` safely via `apps/web/next.config.ts` (and `apps/web/playwright.config.ts` + `apps/web/vitest.integration.config.ts`) using `dotenv` (never overriding existing shell/Vercel env vars) so `next dev`, `next start`, `pnpm test:e2e`, and `pnpm --filter @repo/web test:integration` share the single gitignored root `.env` cleanly.

---

## 2. Planned File Changes

### Create
- `apps/web/src/lib/auth-env.ts` — Zod validation for `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, and optional `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` pair + `isGoogleOAuthConfigured`
- `apps/web/src/lib/username.ts` — `normalizeUsernameBase` and `generateUniqueUsername` (collision-safe URL-safe handle generator matching `^[a-z0-9_]{3,30}$`)
- `apps/web/src/lib/auth-storage.ts` — Better Auth Redis `SecondaryStorage` adapter (`createBetterAuthRedisStorage`) using `REDIS_KEYS.betterAuthSession`
- `apps/web/src/lib/auth.ts` — Lazy `createAuth` & HMR-safe `getAuth` Better Auth server configuration (Drizzle adapter, UUIDv7 IDs, Redis secondary storage, Email/Password + Google OAuth, `user.create.before` username hook, hardened cookies)
- `apps/web/src/lib/auth-client.ts` — Browser-safe Better Auth React client (`authClient`)
- `apps/web/src/lib/auth-guards.ts` — `sanitizeCallbackUrl`, `getServerSession`, `requirePageSession`, `requireApiSession`
- `apps/web/src/app/api/auth/[...all]/route.ts` — Rate-limited Better Auth Next.js catch-all route handler (`createAuthRouteHandlers`, `GET`, `POST`)
- `apps/web/src/app/api/me/route.ts` — Protected `GET /api/me` endpoint returning safe authenticated user summary or HTTP `401`
- `apps/web/src/components/ui/input.tsx` — Accessible `shadcn/ui` Input primitive
- `apps/web/src/components/ui/label.tsx` — Accessible `shadcn/ui` Label primitive
- `apps/web/src/components/ui/card.tsx` — `shadcn/ui` Card layout primitives
- `apps/web/src/components/auth/sign-in-form.tsx` — Responsive Sign In client form + Google OAuth action
- `apps/web/src/components/auth/sign-up-form.tsx` — Responsive Sign Up client form + Google OAuth action
- `apps/web/src/components/auth/sign-out-button.tsx` — Client Sign Out button revoking session and redirecting to `/auth/sign-in`
- `apps/web/src/app/auth/sign-in/page.tsx` — `/auth/sign-in` Server Component (`noindex, nofollow`, authenticated redirect)
- `apps/web/src/app/auth/sign-up/page.tsx` — `/auth/sign-up` Server Component (`noindex, nofollow`, authenticated redirect)
- `apps/web/src/app/feed/page.tsx` — Protected `/feed` placeholder Server Component (`requirePageSession('/feed')`, `noindex, nofollow`, Sign Out button)
- `apps/web/vitest.integration.config.ts` — Isolated Node-environment Vitest config for live PostgreSQL + Redis auth integration tests
- `apps/web/src/__tests__/auth-env.test.ts` — Unit tests for `parseAuthEnv` and Google OAuth pair validation
- `apps/web/src/__tests__/username.test.ts` — Unit tests for `normalizeUsernameBase` and `generateUniqueUsername` (special chars, short names, max length, collision retries)
- `apps/web/src/__tests__/auth-storage.test.ts` — Unit tests for Redis `SecondaryStorage` adapter (`ba:session:*`, TTL, delete, graceful read fallback)
- `apps/web/src/__tests__/auth-guards.test.ts` — Unit tests for `sanitizeCallbackUrl`, `requireApiSession` (`401`), `requirePageSession` (redirect), and `GET /api/me`
- `apps/web/src/__tests__/auth-route.test.ts` — Unit tests for rate-limited `/api/auth/[...all]` (`429` + `Retry-After` on sign-in/sign-up, passthrough under threshold)
- `apps/web/src/__tests__/auth-forms.test.tsx` — React Testing Library component tests for `SignInForm` and `SignUpForm` (validation, error alerts, accessibility, Google button visibility)
- `apps/web/src/__tests__/auth.integration.test.ts` — Live PostgreSQL (`TEST_DATABASE_URL`) + Upstash Redis (`TEST_REDIS_URL`) integration tests verifying Email/Password sign-up/sign-in/sign-out, scrypt hash storage, `HttpOnly`/`SameSite=Lax` cookies, Redis session cache write & eviction, OAuth auto-handle creation, and live brute-force `429` throttling
- `apps/web/e2e/auth.spec.ts` — Playwright E2E tests across desktop & mobile viewports verifying `/auth/sign-in`, `/auth/sign-up` rendering without horizontal overflow and unauthenticated `/feed` → `/auth/sign-in` redirect

### Modify
- `apps/web/package.json` — Add `better-auth` dependency, `dotenv` devDependency, and `test:integration` script
- `apps/web/next.config.ts` — Load workspace-root `.env` safely (without overriding existing env vars) and add `'pg'` to `serverExternalPackages` alongside `'ioredis'`
- `apps/web/vitest.config.ts` — Exclude `src/**/*.integration.test.{ts,tsx}` from default DB/Redis-free `pnpm test`
- `apps/web/playwright.config.ts` — Load workspace-root `.env` so `next start` has auth/DB/Redis env vars during E2E tests
- `apps/web/src/app/page.tsx` — Replace disabled `"Sign In (Coming in P2-S1)"` placeholder with live Sign In and Create Account links
- `apps/web/src/__tests__/home-page.test.tsx` — Update home page assertion to match live Sign In / Create Account links
- `package.json` (root) — Add `"web:test:integration": "pnpm --filter @repo/web test:integration"` script

---

## 3. Data & Migration Plan
- **PostgreSQL Schema Changes:** None. `P1-S2` already created `users`, `sessions`, `accounts`, and `verifications` matching Better Auth's exact Drizzle schema (`packages/db/src/schema/auth.ts`).
- **Redis Keys Used:** `ba:session:<key>` (`REDIS_KEYS.betterAuthSession`) for Better Auth secondary session caching and `rl:auth%3Asignin:<ip>` / `rl:auth%3Asignup:<ip>` for brute-force rate limiting.

---

## 4. Verification & Test Strategy

| Acceptance Criterion (`spec.md` §6) | Automated Verification |
|---|---|
| 1. Better Auth configured with `@repo/db` Drizzle adapter (UUIDv7 IDs) + Redis `secondaryStorage` + `HttpOnly`/`SameSite=Lax` cookies | `apps/web/src/__tests__/auth-storage.test.ts`, `apps/web/src/__tests__/auth.integration.test.ts` |
| 2. Email + Password register, sign in, sign out (hashed password, cookies, Redis cache + immediate DB/Redis revocation) | `apps/web/src/__tests__/auth.integration.test.ts` |
| 3. Google OAuth configured + auto-generated unique URL-safe handle (`^[a-z0-9_]{3,30}$`) on first-time OAuth creation | `apps/web/src/__tests__/auth-env.test.ts`, `apps/web/src/__tests__/username.test.ts`, `apps/web/src/__tests__/auth.integration.test.ts` |
| 4. Server-side guards (`401` on `/api/me`, redirect to `/auth/sign-in` on `/feed`, open-redirect protection) | `apps/web/src/__tests__/auth-guards.test.ts`, `apps/web/e2e/auth.spec.ts` |
| 5. Brute-force throttling via Redis sliding-window rate limiter (`429` + `Retry-After` + `X-RateLimit-*`) | `apps/web/src/__tests__/auth-route.test.ts`, `apps/web/src/__tests__/auth.integration.test.ts` |
| 6. Responsive, accessible `/auth/sign-in` and `/auth/sign-up` pages with `noindex, nofollow` metadata | `apps/web/src/__tests__/auth-forms.test.tsx`, `apps/web/e2e/auth.spec.ts` (desktop & mobile Chromium) |
| 7. Full automated unit, integration, E2E, lint, typecheck, and build verification | `atool verify P2-S1 --json`, `pnpm web:test:integration`, `pnpm test:e2e` |
