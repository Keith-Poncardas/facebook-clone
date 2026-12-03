# Implementation Plan: P6-S2 — E2E Regression Suite, Security Verification & Production Readiness

## 1. Technical Approach

### 1.1 Runtime, Container & Environment Hardening
- **Next.js Response Hardening (`apps/web/next.config.ts`):**
  - Add `poweredByHeader: false` so production and development HTTP responses never expose `X-Powered-By: Next.js`.
- **Realtime Service PaaS Port Compatibility (`apps/realtime/src/env.ts`):**
  - Read `REALTIME_PORT: rawEnv.REALTIME_PORT || rawEnv.PORT || undefined` in `parseRealtimeEnv` so persistent Node hosts (Railway, Render, Fly.io, Dokploy) that inject `PORT` work seamlessly while `REALTIME_PORT` retains explicit precedence and strict Zod `1..65535` validation.
  - Update `apps/realtime/.env.example` (and review root `.env.example` & `apps/web/.env.example`) so all required runtime variables—including `DATABASE_URL` and production `rediss://` TLS comments—are accurately documented with safe synthetic placeholders.
- **Persistent Realtime Container Packaging (`apps/realtime/Dockerfile` + `.dockerignore`):**
  - Multi-stage Node 22 Alpine Dockerfile using `corepack enable` + `pnpm@12.25.1` (`--frozen-lockfile`):
    - Stage 1 (`builder`): installs workspace dependencies and builds `@repo/shared`, `@repo/db`, and `@repo/realtime`.
    - Stage 2 (`runner`): runs as non-root `node` user, installs/copies production dependencies + built `dist/` outputs, sets `NODE_ENV=production`, exposes `4000`, includes a `HEALTHCHECK` against `http://127.0.0.1:${REALTIME_PORT:-4000}/health`, and runs `node apps/realtime/dist/index.js`.
  - Root `.dockerignore` excludes `.git`, `node_modules`, `.env*`, `apps/web/.next`, `test-results`, `playwright-report`, and scratch files.

### 1.2 Automated Security Verification Suite
- **Unit & Static Security Audit (`apps/web/src/__tests__/security-hardening.test.ts` + `apps/realtime/src/__tests__/env.test.ts`):**
  - Verifies `nextConfig.poweredByHeader === false` and production `buildSecurityHeaders({ isProd: true, realtimeUrl: 'https://rt.socialbook.app' })` includes strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `upgrade-insecure-requests`, no `'unsafe-eval'`), HSTS (`max-age=63072000; includeSubDomains; preload`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
  - Verifies `sanitizeError` strips stack traces, PostgreSQL/Redis connection strings, and SQL error details.
  - Performs a recursive filesystem audit over `apps/web/src` asserting that no `'use client'` module references server-only secret env keys (`CLOUDINARY_API_SECRET`, `BETTER_AUTH_SECRET`, `REALTIME_TOKEN_SECRET`, `DATABASE_URL`, `REDIS_URL`, `GOOGLE_CLIENT_SECRET`).
  - Adds unit tests in `apps/realtime/src/__tests__/env.test.ts` verifying `PORT` fallback and `REALTIME_PORT` precedence.
- **Live End-to-End Security Boundary Tests (`apps/web/e2e/security-hardening.spec.ts`):**
  - Executes against live production builds of `apps/web` and `apps/realtime` across both `desktop-chromium` and `mobile-chromium` projects using isolated per-run/per-viewport synthetic TEST-NET `x-forwarded-for` IPs:
    1. **Headers & Fingerprint Audit:** Verifies CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and absence of `x-powered-by` on `/`, `/api/health`, `/robots.txt`, and `/sitemap.xml`.
    2. **Unauthenticated API Isolation:** Verifies `401` + `Cache-Control: no-store` on `/api/feed`, `/api/posts` (`POST`), `/api/uploads`, `/api/conversations`, `/api/notifications`, `/api/realtime/token`, `/api/me/profile` (`PATCH`), and `/api/me/account` (`DELETE`).
    3. **Cross-Origin CSRF Rejection:** Registers two users (Alice & Bob) and verifies authenticated mutation calls with `Origin: https://evil.example.com` (`POST /api/posts`, `PATCH /api/me/profile`, `POST /api/uploads`, `POST /api/conversations/group`, `DELETE /api/me/account`) return HTTP `403`.
    4. **Upload Magic-Byte & Purpose Security:** Verifies authenticated `POST /api/uploads` rejects HTML disguised as `evil.jpg` (`image/jpeg`) with `400`, rejects a valid GIF uploaded with `purpose=AVATAR` (`400`), and rejects oversized payloads cleanly before Cloudinary is called.
    5. **Authorization & Direct API Bypass Isolation:**
       - Bob attempting `PATCH` or `DELETE` on Alice's post → `403`.
       - Bob attempting `POST /api/posts/[id]/share` on Alice's `FRIENDS` or `ONLY_ME` post → `403`.
       - Alice creates a top-level comment, Bob replies (Level 2), Alice toggles `repliesDisabled=true` on her Level-1 comment → Bob's direct API `POST /api/posts/[id]/comments` targeting either the locked Level-1 comment OR its Level-2 child reply returns `403` (verifying subtree reply-lock bypass protection!).
       - Bob (non-member) attempting `GET` / `POST` on Alice's private conversation messages → `403`.
       - Bob attempting `PATCH /api/notifications/[id]/read` on Alice's notification → `403`/`404`.
    6. **Live `apps/realtime` CORS & Token Handshake Enforcement:**
       - Verifies `GET ${REALTIME_URL}/health` returns `200` (`status: ok`).
       - Uses `socket.io-client` to verify unauthenticated connection, forged token connection, and disallowed `Origin: https://evil.example.com` connection are all rejected cleanly by `apps/realtime`.
    7. **Redis Brute-Force Auth Rate Limiting (`429` + `Retry-After`):**
       - Sends rapid invalid credential sign-in requests from a dedicated isolated synthetic IP until HTTP `429` is returned with a valid numeric `Retry-After` header and sanitized JSON body.
    8. **Sanitized Error Payloads:**
       - Sends invalid UUIDs and malformed JSON to API routes and verifies `400` responses never leak stack traces (`at `, `node_modules`) or SQL/connection strings.

### 1.3 Full Multi-Viewport Regression & Integration Verification
- Run all 4 live workspace integration suites sequentially against `TEST_DATABASE_URL` (`*_test`) and `TEST_REDIS_URL` (DB 15):
  - `pnpm db:test:integration`
  - `pnpm redis:test:integration`
  - `pnpm realtime:test:integration`
  - `pnpm web:test:integration`
- Run the **entire** Playwright E2E regression suite (`apps/web/e2e/*.spec.ts`, all 13 specs × 2 viewports = 26 browser test executions) against production builds of `@repo/web` and `@repo/realtime` (using `PLAYWRIGHT_REALTIME_PORT=4100` if `:4000` is occupied locally, then restoring the standard `.next` build via `atool verify P6-S2 --json`).
- Fix any genuine regression or test flakiness surfaced during full-suite execution.

### 1.4 Documentation & Production Readiness Runbooks
- Create `docs/security/security-verification-checklist.md` mapping every control from `docs/context/project-context.md` §7.1 to code modules and test files.
- Create `docs/deployment/production-runbook.md` covering Neon PostgreSQL (pooled vs direct migrations), managed TLS Redis (`rediss://`), Cloudinary, Google OAuth 2.0, Vercel (`apps/web`), persistent Docker (`apps/realtime`), environment variables matrix, smoke verification, rollback procedure, and Git promotion rules.
- Update `docs/architecture/overview.md` and root `README.md` to reflect the completed v1 monorepo and link directly to the runbook and security checklist.

## 2. Planned File Changes

### Create
- `apps/realtime/Dockerfile` — Multi-stage non-root Node 22 Alpine production container for `@repo/realtime` with `/health` healthcheck.
- `.dockerignore` — Clean Docker build context exclusions (omitting `.git`, `node_modules`, `.env*`, `.next`, test artifacts).
- `apps/web/src/__tests__/security-hardening.test.ts` — Unit & static source audit verifying security headers, `poweredByHeader: false`, `sanitizeError`, and zero server-secret references in client modules.
- `apps/web/e2e/security-hardening.spec.ts` — Live multi-viewport E2E security boundary verification (headers, `401`, CSRF `403`, magic-byte uploads, cross-user & subtree reply-lock bypass denial, realtime CORS/auth rejection, Redis `429` rate limit, sanitized errors).
- `docs/security/security-verification-checklist.md` — Complete security control matrix mapped to code and test evidence.
- `docs/deployment/production-runbook.md` — Production provisioning, configuration, deployment, smoke-test, and rollback guide for Vercel + persistent Node host + Neon + Redis + Cloudinary.

### Modify
- `apps/web/next.config.ts` — Add `poweredByHeader: false`.
- `apps/realtime/src/env.ts` — Support `PORT` fallback when `REALTIME_PORT` is unset.
- `apps/realtime/src/__tests__/env.test.ts` — Add tests for `PORT` fallback and `REALTIME_PORT` precedence.
- `apps/realtime/.env.example` — Add required `DATABASE_URL` and production TLS notes.
- `docs/architecture/overview.md` — Document completed system architecture, runtime boundaries, unified write path, Redis Pub/Sub bridge, and data flow.
- `README.md` — Complete project overview, monorepo layout, local setup, testing commands, and links to architecture, security, and deployment docs.

## 3. Data & Migration Plan
- **None.** No database schema changes or new SQL migrations.

## 4. Verification & Test Strategy

| Acceptance Criterion | Automated Test / Evidence Mapping |
|---|---|
| **AC-1** (Runtime & config hardening, Dockerfile, env examples) | `apps/web/src/__tests__/security-hardening.test.ts` (`poweredByHeader: false`), `apps/realtime/src/__tests__/env.test.ts` (`PORT` fallback & `REALTIME_PORT` precedence), `apps/web/e2e/security-hardening.spec.ts` (absence of `x-powered-by` header), file inspection of `apps/realtime/Dockerfile`, `.dockerignore`, and `.env.example` files |
| **AC-2** (Automated security verification suite) | `apps/web/src/__tests__/security-hardening.test.ts` (CSP/HSTS/headers, `sanitizeError`, zero client-bundle secret leakage) + `apps/web/e2e/security-hardening.spec.ts` (live headers, `401`, CSRF `403`, magic-byte upload rejection, authorization & subtree reply-lock bypass `403`, realtime CORS & token rejection, Redis `429` + `Retry-After`, sanitized errors) |
| **AC-3** (Full multi-viewport Playwright E2E regression) | Full run of `pnpm --filter @repo/web test:e2e` across all 13 `apps/web/e2e/*.spec.ts` files on both `desktop-chromium` and `mobile-chromium` |
| **AC-4** (All 4 workspace integration suites & `atool verify`) | `pnpm db:test:integration`, `pnpm redis:test:integration`, `pnpm realtime:test:integration`, `pnpm web:test:integration`, and `atool verify P6-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) |
| **AC-5** (Production deployment runbook & security checklist) | Complete, secret-free `docs/security/security-verification-checklist.md`, `docs/deployment/production-runbook.md`, `docs/architecture/overview.md`, and `README.md` |
