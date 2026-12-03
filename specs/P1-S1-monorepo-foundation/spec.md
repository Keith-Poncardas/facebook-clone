---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-01T16:01:56Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P1-S1 — Monorepo Workspace, Next.js App & Testing Harness

## 1. Traceability
- **Roadmap Phase:** `PHASE-1` (*Monorepo Foundation, Data Layer & Core Infrastructure*)
- **Specification ID:** `P1-S1` (`monorepo-foundation`)
- **Depends On:** None
- **Project Context References:**
  - `docs/context/project-context.md` Section 5 (Technology Stack, Monorepo Workspace Layout, Engineering & Git Workflow Constraints)
  - `docs/context/project-context.md` Section 7.1 (Security — Security HTTP Headers, Validated Env Vars)
  - `.agentic/memory/decisions.md` `ADR-001`, `ADR-002`
  - `docs/roadmap/roadmap.yaml` (`P1-S1`)

## 2. Objective & Scope

### Objective
Establish the foundational `pnpm` workspace monorepo (`apps/web`, `apps/realtime`, `packages/db`, `packages/shared`), Next.js App Router + Tailwind CSS v4 + shadcn/ui baseline, incremental Zod-validated startup environment configuration, enforcing baseline security HTTP headers, shared TypeScript/ESLint tooling, automated testing harnesses (Vitest + React Testing Library + Playwright), and `atool verify` command configuration.

### In Scope
- Root `pnpm` workspace (`pnpm-workspace.yaml`) using pure `pnpm` scripts (`pnpm -r` / `--filter`), zero extra monorepo build orchestrator (no Turborepo).
- Four `@repo/*` workspace packages:
  - `apps/web` (`@repo/web`): Next.js (App Router, latest stable, `src/` directory layout), React, Tailwind CSS v4, shadcn/ui initialized (`components.json`, `cn()` utility, Facebook-inspired blue primary + neutral Light/Dark CSS tokens, Lucide icons, baseline `Button` primitive), minimal smoke-test landing page (`src/app/page.tsx`), and health endpoint (`src/app/api/health/route.ts`).
  - `apps/realtime` (`@repo/realtime`): Lightweight TypeScript Node.js package scaffold with Zod env config and minimal native HTTP `/health` endpoint stub (confirming build, typecheck, lint, and startup validation).
  - `packages/db` (`@repo/db`): TypeScript workspace package scaffold with clean barrel export stub and unit smoke test, ready for `P1-S2` Drizzle schema implementation.
  - `packages/shared` (`@repo/shared`): TypeScript workspace package exporting shared Zod environment parsing helpers and baseline app metadata/constants, ready for `P1-S3` domain caps and realtime contracts.
- Shared TypeScript strict configuration (`tsconfig.base.json`) and ESLint flat config (`eslint.config.mjs`) covering all workspace packages.
- Incremental Zod-validated startup environment configuration for `apps/web` and `apps/realtime`, plus documented `.env.example` files at repo root and in both apps covering all planned full-stack environment variables (grouped by phase).
- Enforcing static Content-Security-Policy (CSP) and baseline security HTTP headers configured in `apps/web/next.config.ts` via a pure, unit-tested header builder helper.
- Vitest configured across all four workspace packages (jsdom + React Testing Library + `@testing-library/jest-dom` in `apps/web`; Node environment in `apps/realtime`, `packages/db`, `packages/shared`) with passing unit and component smoke tests.
- Playwright configured in `apps/web` targeting Chromium (`Desktop Chrome` + mobile viewport `Pixel 5` emulation) with passing E2E smoke tests covering rendering, console/error cleanliness, mobile overflow, and HTTP security headers.
- Updating `.agentic/config.yaml` `commands:` (`test`, `lint`, `typecheck`, `build`) so `atool verify` executes deterministic workspace checks.

### Out of Scope
- Drizzle ORM schema, 15 PostgreSQL tables, `pg_trgm` extensions, Neon client factory, or seed scripts (`P1-S2`).
- Redis client wrapper, sliding-window rate limiter, full domain Zod cap schemas, or API error sanitizer (`P1-S3`).
- Better Auth integration, login/signup pages, Google OAuth, or session guards (`P2-S1`).
- Full mobile/desktop navigation AppShell, multi-column feed layout, or interactive ThemeToggle/ThemeProvider cookie persistence (`P2-S2`).
- Cloudinary SDK integration or `/api/uploads` (`P2-S3`).
- Socket.IO server, WebSocket auth token minting, Redis Pub/Sub subscribers, online presence, or typing indicators (`P5-S1`).
- Dynamic `robots.txt`, `sitemap.xml`, or page-level Open Graph SEO generators (`P6-S1`).
- CI/CD workflows or cloud deployment manifests (`P6-S2`).

## 3. Functional Requirements

### 3.1 Monorepo Workspace & Tooling
1. **Workspace Layout:** Define `pnpm-workspace.yaml` with `apps/*` and `packages/*`.
2. **Package Naming:** Use the `@repo/*` namespace (`@repo/web`, `@repo/realtime`, `@repo/db`, `@repo/shared`) with internal dependencies referenced via `workspace:*`.
3. **Runtime Pinning:** Pin Node.js engine `>=22` and `packageManager` (`pnpm@10.x` or latest stable pnpm) in root `package.json`.
4. **Root Scripts (Pure `pnpm`):** Provide root `package.json` scripts using `pnpm -r` / `pnpm --filter`:
   - `dev` — starts `apps/web` (and optionally `apps/realtime` via `dev:all` / `dev:realtime`)
   - `build` — builds internal packages and both apps (`packages/*`, `apps/realtime`, `apps/web`) in dependency order
   - `typecheck` — runs `tsc --noEmit` across all workspace packages
   - `lint` — runs ESLint across all workspace packages
   - `test` — runs Vitest across all workspace packages (non-watch / single-run CI mode)
   - `test:e2e` — runs Playwright E2E tests in `apps/web`
5. **TypeScript & ESLint Strictness:**
   - Root `tsconfig.base.json` enables `strict: true`, `noUncheckedIndexedAccess: true`, `forceConsistentCasingInFileNames: true`, `isolatedModules: true`, and `skipLibCheck: true`.
   - Each workspace package extends `tsconfig.base.json` with appropriate module resolution and path aliases (`@/*` → `./src/*` in `apps/web`).
   - ESLint flat config lints TypeScript/React/Next.js files with zero warnings/errors on the baseline repository.

### 3.2 `apps/web` Baseline Next.js + Tailwind CSS v4 + shadcn/ui Setup
1. **Directory Structure:** Use `apps/web/src/` layout (`src/app/`, `src/components/ui/`, `src/lib/`).
2. **Tailwind CSS v4 & shadcn/ui:**
   - Configure Tailwind CSS v4 and initialize `shadcn/ui` (`apps/web/components.json`, `apps/web/src/lib/utils.ts` with `cn()`).
   - Define Light and Dark mode CSS custom properties in `apps/web/src/app/globals.css` using a clean Facebook-inspired blue primary accent (`#1877F2` / equivalent OKLCH token) and neutral surface/border tokens, using the `.dark` class selector so `P2-S2` can attach the theme toggle without refactoring CSS tokens.
   - Install `lucide-react` and generate at least one verified `shadcn/ui` primitive (`src/components/ui/button.tsx`).
3. **Baseline Routes for Smoke Verification:**
   - `GET /` (`src/app/page.tsx`): Clean, responsive placeholder landing screen rendered with Tailwind + shadcn/ui `Button` (mobile-friendly, zero horizontal overflow at 393px and 1280px).
   - `GET /api/health` (`src/app/api/health/route.ts`): Returns HTTP `200` JSON `{ "status": "ok", "service": "web", "timestamp": "<ISO-8601>" }` with `Cache-Control: no-store`.

### 3.3 `apps/realtime`, `packages/db`, and `packages/shared` Scaffolds
1. **`packages/shared` (`@repo/shared`):**
   - Exports a reusable `formatZodEnvError(scope, error)` helper that converts Zod validation failures into concise, human-readable messages listing offending variable names and reasons without leaking values.
   - Exports baseline workspace constants (`APP_NAME` placeholder, shared environment enum `NODE_ENV_VALUES`).
   - Compiles cleanly with TypeScript and is imported by both `apps/web` and `apps/realtime` to prove workspace linking works end-to-end.
2. **`packages/db` (`@repo/db`):**
   - Minimal TypeScript package scaffold exporting package metadata/placeholder entry (`src/index.ts`), `tsconfig.json`, and a Vitest smoke test so workspace typecheck/lint/build/test pipelines already cover `@repo/db` ahead of `P1-S2`.
3. **`apps/realtime` (`@repo/realtime`):**
   - TypeScript Node.js service scaffold (`src/index.ts`, `src/env.ts`, `src/server.ts`) that validates its startup env via Zod and serves a lightweight native Node HTTP `GET /health` endpoint returning HTTP `200` `{ "status": "ok", "service": "realtime" }` (no Socket.IO or Redis dependency yet; added in `P5-S1`).
   - Builds cleanly to `dist/` via TypeScript (`tsc`) and passes Vitest unit tests.

### 3.4 Incremental Zod Environment Configuration
1. **Incremental Strictness Policy:**
   - In `P1-S1`, Zod schemas strictly require only the foundational environment variables needed by the baseline workspace.
   - Downstream specs (`P1-S2` Database/Neon, `P1-S3` Redis, `P2-S1` Better Auth & Google OAuth, `P2-S3` Cloudinary, `P5-S1` Realtime Shared Secret) will add their required variables to these schemas when those integrations are wired up.
2. **Web Environment Contract (`apps/web/src/lib/env.ts`):**
   - Separates server-side variables from `NEXT_PUBLIC_*` client-safe variables.
   - Required foundational variables in `P1-S1`:
     - `NODE_ENV`: enum `'development' | 'test' | 'production'` (default `'development'`)
     - `NEXT_PUBLIC_APP_URL`: valid `http(s)` URL (e.g. `http://localhost:3000`)
     - `NEXT_PUBLIC_REALTIME_URL`: valid `http(s)` or `ws(s)` URL (e.g. `http://localhost:4000`)
   - Exposes a pure `parseWebEnv(rawEnv)` function for unit tests and a validated runtime `getWebEnv()` / `env` accessor that fails fast with formatted Zod errors when required variables are missing or malformed.
3. **Realtime Environment Contract (`apps/realtime/src/env.ts`):**
   - Required foundational variables in `P1-S1`:
     - `NODE_ENV`: enum `'development' | 'test' | 'production'` (default `'development'`)
     - `REALTIME_PORT`: coerced integer `1..65535` (default `4000`)
     - `REALTIME_CORS_ORIGIN`: valid `http(s)` URL (e.g. `http://localhost:3000`)
   - Exposes a pure `parseRealtimeEnv(rawEnv)` function and fail-fast startup validation before binding the HTTP server.
4. **`.env.example` Documentation:**
   - Provide `.env.example` at the repository root, `apps/web/.env.example`, and `apps/realtime/.env.example`.
   - Document all planned full-stack environment variables clearly sectioned by phase (Foundation [Required in P1-S1], PostgreSQL/Neon [P1-S2], Redis [P1-S3], Better Auth & Google OAuth [P2-S1], Cloudinary [P2-S3], Realtime Auth Secret [P5-S1]), with safe placeholder values and never real secrets.
   - Ensure `.gitignore` ignores `.env`, `.env.local`, `.env.*.local` while explicitly tracking `*.env.example` / `.env.example`.

### 3.5 Enforcing Baseline Security HTTP Headers & Static CSP
1. **Header Builder (`apps/web/src/lib/security-headers.ts`):**
   - Pure helper `buildSecurityHeaders({ isProd, realtimeUrl })` returning Next.js `Header[]` entries, imported by `apps/web/next.config.ts` and applied to `source: '/(.*)'` (all pages and API routes).
2. **Required Headers:**
   - `Content-Security-Policy` (enforcing):
     - `default-src 'self'`
     - `base-uri 'self'`
     - `form-action 'self'`
     - `frame-ancestors 'none'`
     - `object-src 'none'`
     - `font-src 'self' data:`
     - `img-src 'self' data: blob: https://res.cloudinary.com https://lh3.googleusercontent.com`
     - `style-src 'self' 'unsafe-inline'`
     - `script-src 'self' 'unsafe-inline'` in production; appends `'unsafe-eval'` ONLY when `isProd === false` (for Next.js dev HMR/source maps)
     - `connect-src 'self'` plus normalized `http(s)` and `ws(s)` origins derived from `realtimeUrl` (and `ws:`/`wss:` localhost allowance in non-production for dev HMR)
     - `upgrade-insecure-requests` included ONLY when `isProd === true`
   - `X-Frame-Options: DENY`
   - `X-Content-Type-Options: nosniff`
   - `Referrer-Policy: strict-origin-when-cross-origin`
   - `Permissions-Policy: camera=(), microphone=(), geolocation=(), browsing-topics=()`
   - `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` — included ONLY when `isProd === true` (avoids locking localhost HTTP during development).
3. **SEO Compatibility:** Configuring static security headers in `next.config.ts` (rather than per-request nonce middleware) ensures public SEO routes (`/u/[username]`, `/posts/[id]`) can leverage static/ISR caching without forced dynamic rendering.

### 3.6 Automated Testing Harnesses & `atool verify` Integration
1. **Vitest + React Testing Library:**
   - Configure Vitest in `apps/web` (`jsdom` + `@testing-library/react` + `@testing-library/jest-dom` + `@vitejs/plugin-react`), `apps/realtime` (`node`), `packages/db` (`node`), and `packages/shared` (`node`).
   - Baseline Vitest tests must verify:
     - `packages/shared`: `formatZodEnvError` formatting and secret-free error messages.
     - `packages/db`: package export smoke test.
     - `apps/realtime`: `parseRealtimeEnv` valid/invalid/missing-var fail-fast tests + HTTP `/health` handler test.
     - `apps/web`: `parseWebEnv` valid/invalid/missing-var fail-fast tests, `buildSecurityHeaders` (dev vs prod HSTS/CSP/realtime WS derivation), `/api/health` route handler test, and a React Testing Library component test rendering the baseline page / shadcn `Button`.
2. **Playwright E2E Harness (`apps/web/playwright.config.ts`):**
   - Configure Playwright with Chromium across two projects:
     - `desktop-chromium` (`Desktop Chrome`, 1280×720)
     - `mobile-chromium` (`Pixel 5`, mobile viewport + touch emulation)
   - Configure `webServer` to boot `apps/web` with valid foundational env vars when running `pnpm test:e2e`.
   - Baseline Playwright smoke tests (`apps/web/e2e/smoke.spec.ts`) must verify:
     - `/` renders with HTTP `200`, visible baseline UI content, zero uncaught page/console errors, and no horizontal overflow (`scrollWidth <= clientWidth`) on both desktop and mobile viewports.
     - Responses from `/` and `/api/health` include `content-security-policy`, `x-frame-options`, `x-content-type-options`, `referrer-policy`, and `permissions-policy`.
3. **`.agentic/config.yaml` Verification Commands:**
   - Populate `commands` in `.agentic/config.yaml`:
     - `test: 'pnpm test'`
     - `lint: 'pnpm lint'`
     - `typecheck: 'pnpm typecheck'`
     - `build: 'pnpm build'`
   - `pnpm test:e2e` runs Playwright separately during E2E verification and `P1-S1` verification so `atool verify` stays fast for inner-loop runs.

## 4. Data & Interface Contracts

### 4.1 Database Impacts
None. No database tables, migrations, or PostgreSQL connections are created in `P1-S1` (deferred to `P1-S2`).

### 4.2 Workspace Package Contracts

| Package | Path | Exports (P1-S1 Baseline) |
|---|---|---|
| `@repo/shared` | `packages/shared` | `formatZodEnvError`, `NODE_ENV_VALUES`, baseline workspace constants |
| `@repo/db` | `packages/db` | Baseline package version/metadata stub (`DB_PACKAGE_READY`) for workspace resolution |
| `@repo/realtime` | `apps/realtime` | `parseRealtimeEnv`, `createHealthServer`, standalone HTTP entrypoint |
| `@repo/web` | `apps/web` | Next.js App Router app (`/` and `/api/health`), `parseWebEnv`/`getWebEnv`, `buildSecurityHeaders`, `cn()`, shadcn `Button` |

### 4.3 HTTP Endpoints (Baseline Smoke Contracts)
- **`GET /api/health` (`apps/web`):**
  - Response `200 OK`, `Content-Type: application/json`, `Cache-Control: no-store`
  - Body: `{ "status": "ok", "service": "web", "timestamp": "<ISO-8601>" }`
- **`GET /health` (`apps/realtime`):**
  - Response `200 OK`, `Content-Type: application/json`
  - Body: `{ "status": "ok", "service": "realtime", "timestamp": "<ISO-8601>" }`

## 5. Edge Cases, Error Handling & Security

- **Missing or Malformed Env Variables:**
  - Missing `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_REALTIME_URL`, or `REALTIME_CORS_ORIGIN`, or non-URL strings (e.g., `"not-a-url"`), or out-of-range `REALTIME_PORT` (e.g., `0`, `70000`, `"abc"`) MUST throw an explicit error listing every invalid variable name and Zod issue message.
  - Formatted error messages MUST NEVER print the raw values of environment variables so future secret variables (DB URLs, API keys, auth secrets) cannot leak into crash logs.
- **Realtime URL Origin Normalization in CSP:**
  - If `NEXT_PUBLIC_REALTIME_URL` is configured with `http://` or `https://` (standard for Socket.IO clients) OR `ws://` / `wss://`, `buildSecurityHeaders` MUST derive both the HTTP origin and matching WebSocket origin (`http:` ↔ `ws:`, `https:` ↔ `wss:`) into `connect-src` without throwing on malformed input or trailing paths.
- **Production vs Development Security Headers:**
  - `Strict-Transport-Security` and `upgrade-insecure-requests` MUST ONLY be emitted in `production` mode to prevent browsers from pinning HTTPS on `http://localhost:3000`.
  - `'unsafe-eval'` MUST NEVER appear in production `script-src`.
- **Windows & Cross-Platform Compatibility:**
  - Workspace scripts, Vitest configs, Playwright configs, and `.env` handling MUST work cleanly on Windows PowerShell (current dev OS) as well as Linux/macOS (CI & Vercel). Avoid POSIX-only shell syntax (`VAR=val cmd`) in `package.json` scripts.
- **Client Bundle Boundary:**
  - Server-only environment parsing must not leak non-`NEXT_PUBLIC_*` environment variables into client components.
- **Git & Artifact Hygiene:**
  - `.gitignore` must exclude `node_modules`, `.next`, `dist`, `playwright-report`, `test-results`, `coverage`, `.env`, and `.env*.local` while preserving `.env.example` and `.agentic/` artifacts.

## 6. Acceptance Criteria

- [ ] `pnpm-workspace.yaml` and root `package.json` define the `@repo/web`, `@repo/realtime`, `@repo/db`, and `@repo/shared` workspace packages using pure `pnpm` scripts (no Turborepo), with `@repo/shared` imported cleanly by both `apps/web` and `apps/realtime`.
- [ ] `apps/web` uses the `src/` layout with Next.js App Router, Tailwind CSS v4, and initialized shadcn/ui (`components.json`, `cn()`, Facebook-inspired blue + neutral Light/Dark CSS tokens, `Button` component), rendering `/` and `/api/health` cleanly.
- [ ] `.env.example` files exist at repo root, `apps/web/.env.example`, and `apps/realtime/.env.example` documenting all full-stack env vars by phase; missing or malformed foundational env vars fail fast with clear, secret-free Zod validation errors verified by Vitest unit tests.
- [ ] `apps/web` returns enforcing `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy` on all routes (`/` and `/api/health`), with `Strict-Transport-Security` and `upgrade-insecure-requests` enabled in production and `'unsafe-eval'` excluded in production.
- [ ] `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, and `pnpm test` (Vitest + React Testing Library across all four workspace packages) all pass cleanly on Windows with zero errors.
- [ ] `pnpm test:e2e` runs Playwright Chromium across both `desktop-chromium` and `mobile-chromium` viewports and passes smoke tests verifying page rendering, zero console/page errors, zero mobile horizontal overflow, and live HTTP security headers.
- [ ] `.agentic/config.yaml` has `commands.test`, `commands.lint`, `commands.typecheck`, and `commands.build` configured and `atool verify P1-S1 --json` executes them cleanly.
