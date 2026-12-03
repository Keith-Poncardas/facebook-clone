---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-03T03:26:26Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P6-S2 — E2E Regression Suite, Security Verification & Production Readiness

## 1. Traceability
- **Roadmap Phase:** `PHASE-6` (*SEO Optimization, Security Hardening & Production Readiness*)
- **Specification ID:** `P6-S2` (`security-hardening-e2e-regression`)
- **Depends On:** `P3-S4` (`IMPLEMENTED`), `P5-S2` (`IMPLEMENTED`), `P5-S3` (`IMPLEMENTED`), `P6-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 5 (Monorepo workspace layout, Vercel `apps/web` + persistent Node `apps/realtime`, mandatory multi-layer testing, strict Git branching workflow)
  - `docs/context/project-context.md` Section 6 (External Integrations: Neon PostgreSQL, authenticated TLS Redis, Cloudinary server-only uploads, Google OAuth 2.0, `apps/realtime` strict CORS & signed token handshake)
  - `docs/context/project-context.md` Section 7.1 (First-class Security: auth/session cookies & instant revocation, Zod validation & caps, CSRF/origin checks, Redis rate limiting, security HTTP headers CSP/HSTS/X-Frame-Options/nosniff/Referrer-Policy, tight realtime CORS, magic-byte upload checks, sanitized errors, zero secret/PII leakage)
  - `docs/context/project-context.md` Section 7.2 (Performance & Maintainability: cursor pagination, zero N+1 queries, Redis caching)
  - `docs/database/architecture.md` Section 2.7 (Redis keyspace & TLS production config), Section 4.1–4.2 (DB constraints & hybrid account deletion), Section 5.2 (Neon pooled vs direct migration connections)
  - `.agentic/memory/decisions.md` `ADR-001` through `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P6-S2`)

## 2. Objective & Scope

### Objective
Finalize SocialBook for production deployment by executing a comprehensive security hardening audit and automated security verification suite, running the complete multi-viewport (desktop + mobile) Playwright E2E regression suite and all workspace integration suites against production builds of `apps/web` and `apps/realtime`, closing any remaining runtime or configuration gaps, and delivering complete production deployment artifacts and runbooks for Vercel (`apps/web`), a persistent Node container host (`apps/realtime`), Neon PostgreSQL, managed TLS Redis, and Cloudinary.

### In Scope
1. **Production Security & Runtime Hardening (`apps/web` & `apps/realtime`):**
   - Disable `X-Powered-By` response fingerprinting in `apps/web/next.config.ts` (`poweredByHeader: false`).
   - Support standard PaaS `PORT` environment fallback alongside `REALTIME_PORT` in `apps/realtime/src/env.ts` (`REALTIME_PORT ?? PORT ?? 4000`) while keeping strict Zod integer range validation (`1..65535`).
   - Align environment documentation across `.env.example`, `apps/web/.env.example`, and `apps/realtime/.env.example` (including adding the required `DATABASE_URL` to `apps/realtime/.env.example` and documenting production TLS `rediss://` + Neon pooled/direct URLs).
   - Provide a minimal, multi-stage, non-root production `apps/realtime/Dockerfile` (and root `.dockerignore`) so `apps/realtime` builds and runs cleanly on persistent Node/container platforms (Railway, Fly.io, Render, Dokploy, VPS) with health check support against `GET /health`.
   - Audit client-side bundles/imports to confirm server-only secrets (`CLOUDINARY_API_SECRET`, `BETTER_AUTH_SECRET`, `REALTIME_TOKEN_SECRET`, `DATABASE_URL`, `REDIS_URL`) are never referenced or bundled in client code.
2. **Automated Security Verification Suite (`apps/web/src/__tests__/security-hardening.test.ts` & `apps/web/e2e/security-hardening.spec.ts`):**
   - **Unit/Static Security Tests (`security-hardening.test.ts`):**
     - Verifies `next.config.ts` disables `poweredByHeader`, production `buildSecurityHeaders({ isProd: true })` emits strict CSP (no `unsafe-eval`, includes `upgrade-insecure-requests`, `frame-ancestors 'none'`, `object-src 'none'`), HSTS (`max-age=63072000; includeSubDomains; preload`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`.
     - Verifies `apps/realtime/src/env.ts` rejects wildcard CORS (`*`), invalid schemes, short secrets (`<32` chars), and honors `REALTIME_PORT` / `PORT` precedence without echoing secret values in error messages.
     - Verifies `sanitizeError` strips stack traces, PostgreSQL/Redis connection strings, and internal SQL errors.
     - Static source audit ensuring server-only secret env keys (`CLOUDINARY_API_SECRET`, `BETTER_AUTH_SECRET`, `REALTIME_TOKEN_SECRET`, `DATABASE_URL`, `REDIS_URL`) are never referenced inside `'use client'` modules.
   - **Live End-to-End Security Boundary Tests (`apps/web/e2e/security-hardening.spec.ts`):**
     - Security headers & absence of `X-Powered-By` on `/`, `/api/health`, `/robots.txt`, `/sitemap.xml`.
     - Unauthenticated API isolation (`401` + `Cache-Control: no-store`) across protected routes (`/api/feed`, `/api/posts`, `/api/uploads`, `/api/conversations`, `/api/notifications`, `/api/realtime/token`, `/api/me/profile`, `/api/me/account`).
     - Cross-origin CSRF enforcement (`403`) on authenticated mutations when `Origin: https://evil.example.com` is sent (`POST /api/posts`, `PATCH /api/me/profile`, `POST /api/uploads`, `POST /api/conversations/group`, `DELETE /api/me/account`).
     - Server-side upload magic-byte & size/purpose checks (`POST /api/uploads` rejecting spoofed HTML/text disguised as `.jpg`, GIF uploaded as `AVATAR`, and oversized payloads before Cloudinary).
     - Authorization & bypass isolation:
       - Cross-user post edit/delete (`403`) and non-public post reshare (`403`).
       - Direct API bypass attempts against `repliesDisabled=true` comments AND their Level-2 child replies (`403` subtree lock enforcement).
       - Non-member conversation history & message send (`403`) and text-only message validation (`400` on empty/oversized payloads).
       - Cross-user notification mark-read denial (`403`/`404`).
     - Live `apps/realtime` Socket.IO security checks: `/health` returns `200`, missing/invalid/forged token handshakes are rejected, and disallowed `Origin: https://evil.example.com` connections are blocked by CORS.
     - Redis-backed rate limiting: rapid brute-force sign-in attempts from an isolated test IP trigger HTTP `429` with a `Retry-After` header and sanitized JSON payload.
     - Error sanitization: malformed UUIDs and invalid JSON return clean `400` JSON with zero stack traces, SQL terms, or secrets.
3. **Full Multi-Viewport E2E & Multi-Layer Regression Execution:**
   - Run and verify the **complete** Playwright E2E regression suite across both `desktop-chromium` and `mobile-chromium` viewports (`smoke`, `auth`, `shell-theme`, `profile-settings`, `friends-following`, `posts`, `newsfeed-likes-shares`, `search-discovery`, `comments`, `messaging`, `notifications`, `seo`, and the new `security-hardening` spec).
   - Run and verify all 4 workspace unit test suites (`pnpm test`), all 4 live integration test suites (`pnpm db:test:integration`, `pnpm redis:test:integration`, `pnpm realtime:test:integration`, `pnpm web:test:integration`), `pnpm lint`, `pnpm typecheck`, and production builds for both `apps/web` and `apps/realtime` (`pnpm build`).
   - Fix any regression or flakiness discovered during full-suite execution.
4. **Security Checklist, Architecture Overview & Production Deployment Runbook:**
   - Write `docs/security/security-verification-checklist.md` mapping every Project Context Section 7.1 security control to its implementing module and automated test evidence.
   - Write `docs/deployment/production-runbook.md` covering step-by-step production provisioning, environment variables matrix, Neon PostgreSQL pooled vs direct migration workflow (`DATABASE_DIRECT_URL`), managed TLS Redis (`rediss://`), Cloudinary signed server-only setup, Google OAuth callback configuration, Vercel (`apps/web`) deployment, persistent Node/Docker (`apps/realtime`) deployment, smoke verification, rollback procedure, and Git release workflow (`feature/*` → `development` → `main` under explicit developer control).
   - Update `docs/architecture/overview.md` and root `README.md` with accurate monorepo architecture, local development, testing commands, and links to the deployment runbook and security checklist.

### Out of Scope
- Executing live cloud deployments, provisioning real Vercel/Neon/Redis/Cloudinary accounts, or pushing/merging Git branches (strictly under explicit developer control per Project Context Section 5).
- Adding new end-user product features beyond v1 scope (e.g., user blocking, platform moderation admin panel, multi-reaction emojis, chat file attachments, email verification/password reset emails).
- External penetration testing, load/stress testing infrastructure (k6/Artillery), or paid WAF/observability SaaS integrations.
- Database schema changes or new SQL migrations.

## 3. Functional Requirements

### FR-1: Production Runtime & Environment Hardening
1. `apps/web/next.config.ts` MUST set `poweredByHeader: false` so HTTP responses never emit `X-Powered-By: Next.js`.
2. `apps/realtime/src/env.ts` MUST accept `REALTIME_PORT` with fallback to `PORT` (for PaaS hosts like Railway/Render/Fly.io) and default `4000`, preserving strict Zod validation (`1..65535`).
3. `apps/realtime/.env.example` MUST include all required runtime variables (`NODE_ENV`, `REALTIME_PORT`, `REALTIME_CORS_ORIGIN`, `DATABASE_URL`, `REDIS_URL`, `REALTIME_TOKEN_SECRET`) with safe placeholder values and TLS notes (`rediss://` in production).
4. `apps/realtime/Dockerfile` MUST build `@repo/shared`, `@repo/db`, and `@repo/realtime` inside a clean multi-stage Node 22 Alpine image, run as a non-root user (`node`), expose port `4000` (configurable via `PORT`/`REALTIME_PORT`), and include a `HEALTHCHECK` targeting `http://127.0.0.1:${REALTIME_PORT:-4000}/health`.

### FR-2: Automated Security Verification (Unit + Live E2E)
1. `apps/web/src/__tests__/security-hardening.test.ts` MUST verify:
   - Production vs development security header matrix (CSP directives, HSTS in production only, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`) and `nextConfig.poweredByHeader === false`.
   - `sanitizeError` redacts stack traces, connection URLs, and raw SQL errors.
   - No `'use client'` source file in `apps/web/src` references server-only secret environment variables (`CLOUDINARY_API_SECRET`, `BETTER_AUTH_SECRET`, `REALTIME_TOKEN_SECRET`, `DATABASE_URL`, `REDIS_URL`, `GOOGLE_CLIENT_SECRET`).
2. `apps/realtime/src/__tests__/env.test.ts` MUST additionally verify `PORT` fallback when `REALTIME_PORT` is unset and `REALTIME_PORT` precedence when both are set.
3. `apps/web/e2e/security-hardening.spec.ts` MUST execute against live production builds of `apps/web` and `apps/realtime` (both desktop and mobile Chromium projects) and verify:
   - Baseline security headers present and `x-powered-by` absent on `/`, `/api/health`, `/robots.txt`, `/sitemap.xml`.
   - Unauthenticated requests to protected APIs return `401` with `Cache-Control: no-store`.
   - Authenticated cross-origin mutation requests (`Origin: https://evil.example.com`) return `403`.
   - Spoofed magic-byte uploads (HTML renamed to `.jpg`) and GIF avatar uploads return `400` server-side before Cloudinary.
   - Cross-user post mutation (`403`), non-public reshare (`403`), direct API subtree reply-lock bypass on both a locked comment and its Level-2 child (`403`), non-member conversation read/write (`403`), and cross-user notification mark-read (`403`/`404`).
   - Live `apps/realtime` Socket.IO rejects unauthenticated, invalid-token, and disallowed-origin (`https://evil.example.com`) connections while serving `GET /health` (`200`).
   - Redis-backed auth rate limiter returns HTTP `429` with `Retry-After` on rapid brute-force sign-in attempts from an isolated test IP.
   - Malformed API requests return sanitized JSON without stack traces or internal DB details.

### FR-3: Full Multi-Viewport E2E & Integration Regression Pass
1. All Playwright E2E test files in `apps/web/e2e/*.spec.ts` (covering auth, responsive shell & Light/Dark persistence, profiles/settings & hybrid account deletion, independent friends/follows, posts CRUD/visibility, newsfeed/likes/shares, search/discovery, 3-level nested comments & reply-lock, two-browser real-time messaging & group admin/kick eviction, live notifications, SEO/crawler boundaries, and security hardening) MUST pass cleanly across both `desktop-chromium` and `mobile-chromium`.
2. All 4 workspace integration suites (`db`, `shared`/Redis, `realtime`, `web`) MUST pass cleanly against the isolated `*_test` PostgreSQL database and test Redis DB.
3. `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pnpm build` MUST all exit `0`.

### FR-4: Security Checklist, Architecture Overview & Production Deployment Documentation
1. `docs/security/security-verification-checklist.md` MUST provide a complete, evidence-backed checklist covering every control in `docs/context/project-context.md` Section 7.1 (Authentication & Sessions, Authorization & Ownership, Input Validation & XSS/SQLi/CSRF, Rate Limiting & Headers & CORS, File Upload Security, Privacy & SEO Boundaries, Secret & Error Hygiene).
2. `docs/deployment/production-runbook.md` MUST provide complete, actionable production setup instructions for:
   - Neon PostgreSQL (pooled `DATABASE_URL` for runtime vs direct `DATABASE_DIRECT_URL` for `pnpm db:migrate` + `pg_trgm` verification).
   - Managed TLS Redis (`rediss://`, auth credentials, eviction policy `noeviction` for Pub/Sub & rate limiting).
   - Cloudinary (server-only credentials, folder/transformation hygiene).
   - Google OAuth 2.0 (authorized origins & `/api/auth/callback/google` redirect URIs).
   - Vercel deployment of `apps/web` (Root Directory / monorepo build command, required env vars, `NEXT_PUBLIC_APP_URL` and `NEXT_PUBLIC_REALTIME_URL` alignment).
   - Persistent Node/Docker deployment of `apps/realtime` (`apps/realtime/Dockerfile`, `REALTIME_CORS_ORIGIN` exact match to Vercel origin, shared `REALTIME_TOKEN_SECRET`, `/health` probe, graceful `SIGTERM` shutdown).
   - Post-deploy smoke verification & rollback checklist.
3. `docs/architecture/overview.md` and `README.md` MUST document the completed monorepo structure, local development workflow, test commands, and links to `docs/deployment/production-runbook.md` and `docs/security/security-verification-checklist.md`.

## 4. Data & Interface Contracts

- **Database Schema Impacts:** None (zero migrations or schema modifications).
- **Environment Variable Contracts:**
  - `apps/realtime`: adds optional `PORT` fallback when `REALTIME_PORT` is omitted (`REALTIME_PORT` takes precedence when both are set).
  - All existing Zod schemas in `apps/web/src/lib/env.ts`, `packages/db/src/env.ts`, `packages/shared/src/server/env.ts`, and `apps/realtime/src/env.ts` remain backward-compatible.
- **New/Updated Repository Artifacts:**
  - `apps/web/next.config.ts` (`poweredByHeader: false`)
  - `apps/realtime/src/env.ts` (`PORT` fallback) & `apps/realtime/.env.example` (adds `DATABASE_URL` & production notes)
  - `apps/realtime/Dockerfile` & `.dockerignore`
  - `apps/web/src/__tests__/security-hardening.test.ts`
  - `apps/web/e2e/security-hardening.spec.ts`
  - `docs/security/security-verification-checklist.md`
  - `docs/deployment/production-runbook.md`
  - `docs/architecture/overview.md` & `README.md`

## 5. Edge Cases, Error Handling & Security

- **Rate-Limit Test Isolation:** E2E rate-limit tests in `security-hardening.spec.ts` MUST use unique per-run/per-viewport `x-forwarded-for` synthetic TEST-NET IPs (e.g., `198.51.100.x` / `203.0.113.x`) so parallel Playwright workers (`desktop-chromium` and `mobile-chromium`) never interfere with each other's rate-limit buckets or starve sibling E2E specs.
- **Port Isolation During Local E2E Runs:** When executing the full Playwright E2E regression suite locally alongside a running dev server on `:4000`, `PLAYWRIGHT_REALTIME_PORT` can be configured (e.g., `4100`) with a matching `NEXT_PUBLIC_REALTIME_URL` build, and the standard default `.env` production build MUST be restored via `pnpm build` / `atool verify P6-S2 --json` afterward.
- **Zero Secret Leakage in Docs & Tests:** All `.env.example` files, runbooks, checklists, and test fixtures MUST use clearly synthetic placeholders and MUST NEVER echo real credentials from `.env`.
- **Docker Container Hygiene:** `apps/realtime/Dockerfile` runs as non-root `node` user, omits `.env` files via `.dockerignore`, and copies only built artifacts + production workspace dependencies.
- **Git Workflow Safety:** All work remains on `feature/P6-S2-security-hardening-e2e-regression`; no merges to `development` or `main` and no remote pushes occur without explicit developer authorization.

## 6. Acceptance Criteria

- [ ] **AC-1 (Runtime & Config Security Hardening):** `apps/web/next.config.ts` sets `poweredByHeader: false` (verified via live HTTP headers with no `x-powered-by`), `apps/realtime/src/env.ts` supports `REALTIME_PORT` with `PORT` fallback and strict validation, `apps/realtime/.env.example` documents all required variables (including `DATABASE_URL`), and `apps/realtime/Dockerfile` + `.dockerignore` provide a non-root production container build with `/health` check.
- [ ] **AC-2 (Automated Security Verification Suite):** Unit security tests (`apps/web/src/__tests__/security-hardening.test.ts`, `apps/realtime/src/__tests__/env.test.ts`) and live Playwright security E2E tests (`apps/web/e2e/security-hardening.spec.ts`) pass cleanly, proving CSP/HSTS/security headers, zero client-bundle secret leakage, CSRF origin blocking (`403`), unauthenticated API isolation (`401`), magic-byte upload rejection (`400`), authorization & subtree reply-lock bypass denial (`403`), realtime CORS & invalid-token rejection, Redis brute-force rate limiting (`429` + `Retry-After`), and sanitized error payloads.
- [ ] **AC-3 (Full Multi-Viewport Playwright E2E Regression):** The entire Playwright E2E suite (`apps/web/e2e/*.spec.ts`, all 13 specs covering auth, shell/theme, profiles/account deletion, friends/follows, posts/visibility, newsfeed/likes/shares, search/discovery, nested comments/reply-locking, real-time direct/group messaging & kick eviction, live notifications, SEO/crawler boundaries, and security hardening) passes cleanly across both `desktop-chromium` and `mobile-chromium` viewports.
- [ ] **AC-4 (All Workspace Integration Suites & Build Gate):** All 4 workspace integration suites (`pnpm db:test:integration`, `pnpm redis:test:integration`, `pnpm realtime:test:integration`, `pnpm web:test:integration`) and `atool verify P6-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build` for both `apps/web` and `apps/realtime`) pass with exit code `0`.
- [ ] **AC-5 (Production Deployment Runbook & Security Checklist):** `docs/security/security-verification-checklist.md`, `docs/deployment/production-runbook.md`, `docs/architecture/overview.md`, and `README.md` are complete, accurate, secret-free, and cover Vercel (`apps/web`), persistent Node/Docker (`apps/realtime`), Neon PostgreSQL, managed TLS Redis, Cloudinary, Google OAuth, and rollback/verification procedures.
