# Implementation Plan: P1-S1 — Monorepo Workspace, Next.js App & Testing Harness

## 1. Technical Approach

### 1.1 Monorepo Architecture & Pure `pnpm` Orchestration
- Use a flat `pnpm` workspace (`pnpm-workspace.yaml` matching `apps/*` and `packages/*`) with `@repo/*` package names (`@repo/web`, `@repo/realtime`, `@repo/db`, `@repo/shared`) and zero extra monorepo build orchestrator (no Turborepo).
- Pin Node.js `>=22.0.0` and `packageManager` (`pnpm@10.x`) in root `package.json`.
- Orchestrate tasks via root `package.json` scripts using pure `pnpm` filters and recursive runs (`pnpm -r`), keeping every command Windows PowerShell-compatible (no inline POSIX `KEY=val cmd` shell syntax):
  - `build`: compiles internal libraries (`@repo/shared`, `@repo/db`) and `@repo/realtime` via `tsc`, then builds `@repo/web` via `next build`.
  - `typecheck`, `lint`, `test`: execute across all four workspace packages (`pnpm -r ...`).
  - `test:e2e`: executes Playwright in `@repo/web`.
- For shared internal packages (`@repo/shared`, `@repo/db`), use `"type": "module"` with `exports["."]` pointing `"types"` to `./src/index.ts` and `"import"` to `./dist/index.js` (with `transpilePackages: ['@repo/shared', '@repo/db']` in `apps/web/next.config.ts`). This lets `pnpm typecheck` and `next dev`/`next build` resolve TypeScript cleanly before a prior build while `apps/realtime` runs clean Node ESM from `dist/`.

### 1.2 Shared TypeScript & ESLint Tooling
- Root `tsconfig.base.json` defines strict baseline compiler options (`strict: true`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`, `forceConsistentCasingInFileNames: true`, `skipLibCheck: true`).
- Package-level `tsconfig.json` files extend `../../tsconfig.base.json`:
  - `apps/web`: `moduleResolution: "Bundler"`, `jsx: "preserve"`, `@/*` → `./src/*`, Next.js plugin.
  - `apps/realtime`, `packages/shared`, `packages/db`: `module: "NodeNext"`, `moduleResolution: "NodeNext"`, emitting to `dist/` with `.d.ts` declarations.
- Shared ESLint 9 flat config (`eslint.config.mjs`) using `@eslint/js`, `typescript-eslint`, and Next.js ESLint rules for `apps/web`, with per-package `lint` scripts so `pnpm -r lint` enforces zero errors/warnings across all packages.

### 1.3 `apps/web` Baseline UI (Next.js App Router + Tailwind CSS v4 + shadcn/ui)
- Use `apps/web/src/` layout (`src/app/`, `src/components/ui/`, `src/lib/`).
- Configure Tailwind CSS v4 (`@tailwindcss/postcss`) and `shadcn/ui` (`components.json`, `cn()` helper in `src/lib/utils.ts`, `lucide-react`, baseline `src/components/ui/button.tsx`).
- Author Light and Dark mode CSS custom properties in `src/app/globals.css` with `@custom-variant dark (&:is(.dark *));` and a Facebook-inspired blue primary accent (`#1877F2` / OKLCH equivalent) + neutral surfaces/borders so `P2-S2` can wire theme switching without refactoring CSS tokens.
- Implement minimal smoke-test routes:
  - `src/app/page.tsx`: semantic `<main>` baseline landing view using Tailwind + shadcn `Button` + `@repo/shared` `APP_NAME`.
  - `src/app/api/health/route.ts`: `GET` returning HTTP `200` JSON `{ status: "ok", service: "web", timestamp }` with `Cache-Control: no-store`.

### 1.4 Incremental Zod Environment Validation
- Implement `formatZodEnvError(scope, error)` in `@repo/shared` (`packages/shared/src/env.ts`) that prints missing/invalid variable names and Zod issue descriptions without ever echoing raw variable values.
- Implement `apps/web/src/lib/env.ts` (`parseWebEnv(rawEnv)` + `getWebEnv()`) validating foundational keys only (`NODE_ENV`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_REALTIME_URL`), cleanly separating server vs `NEXT_PUBLIC_*` namespaces.
- Implement `apps/realtime/src/env.ts` (`parseRealtimeEnv(rawEnv)` + `getRealtimeEnv()`) validating `NODE_ENV`, `REALTIME_PORT` (coerced integer `1..65535`, default `4000`), and `REALTIME_CORS_ORIGIN` (`http(s)` URL).
- Provide root `.env.example`, `apps/web/.env.example`, and `apps/realtime/.env.example` documenting all planned full-stack env vars grouped by roadmap phase (`P1-S1` Required vs `P1-S2`–`P5-S1` future phases).

### 1.5 Enforcing Static Security HTTP Headers & CSP
- Implement pure `buildSecurityHeaders({ isProd, realtimeUrl })` in `apps/web/src/lib/security-headers.ts` and invoke it in `apps/web/next.config.ts` (`async headers()` for `source: "/(.*)"`).
- Normalize `realtimeUrl` (`http:` ↔ `ws:`, `https:` ↔ `wss:`) into `connect-src`, pre-allow Cloudinary (`https://res.cloudinary.com`) and Google avatars (`https://lh3.googleusercontent.com`) in `img-src`, apply `'unsafe-eval'` only in non-production, and apply `Strict-Transport-Security` + `upgrade-insecure-requests` only in production.

### 1.6 Multi-Layer Automated Testing & `atool verify`
- **Vitest:** Configured in all four workspace packages (`jsdom` + React Testing Library + `@testing-library/jest-dom` in `apps/web`; `node` environment in `apps/realtime`, `packages/db`, `packages/shared`).
- **Playwright:** Configured in `apps/web/playwright.config.ts` with Chromium `desktop-chromium` (`Desktop Chrome`) and `mobile-chromium` (`Pixel 5`) projects, using Playwright's cross-platform `webServer.env` to inject foundational env vars during E2E runs.
- **`atool verify`:** Configure `.agentic/config.yaml` `commands` (`test: 'pnpm test'`, `lint: 'pnpm lint'`, `typecheck: 'pnpm typecheck'`, `build: 'pnpm build'`), keeping Playwright E2E on `pnpm test:e2e`.

## 2. Planned File Changes

### Create
- `pnpm-workspace.yaml` — Declares `apps/*` and `packages/*` workspace members
- `package.json` — Root workspace manifest, Node `>=22` / `pnpm` pin, and pure `pnpm` workspace scripts
- `tsconfig.base.json` — Shared strict TypeScript base configuration
- `eslint.config.mjs` — Shared ESLint 9 flat config for TypeScript, Node, React, and Next.js
- `.env.example` — Root full-stack environment variable reference grouped by roadmap phase
- `packages/shared/package.json` — `@repo/shared` manifest (`zod` dependency, `build`/`typecheck`/`lint`/`test`)
- `packages/shared/tsconfig.json` — TypeScript NodeNext build config extending `tsconfig.base.json`
- `packages/shared/vitest.config.ts` — Node-environment Vitest config
- `packages/shared/src/constants.ts` — Shared `APP_NAME` placeholder and `NODE_ENV_VALUES`
- `packages/shared/src/env.ts` — Secret-free `formatZodEnvError` helper
- `packages/shared/src/index.ts` — Barrel exports for `@repo/shared`
- `packages/shared/src/__tests__/env.test.ts` — Unit tests verifying `formatZodEnvError` formatting and zero value leakage
- `packages/db/package.json` — `@repo/db` manifest scaffold ready for `P1-S2`
- `packages/db/tsconfig.json` — TypeScript NodeNext build config extending `tsconfig.base.json`
- `packages/db/vitest.config.ts` — Node-environment Vitest config
- `packages/db/src/index.ts` — Minimal typed scaffold export (`DB_PACKAGE_READY`)
- `packages/db/src/__tests__/index.test.ts` — Package smoke test
- `apps/realtime/package.json` — `@repo/realtime` manifest depending on `@repo/shared` and `zod`
- `apps/realtime/tsconfig.json` — TypeScript NodeNext build config extending `tsconfig.base.json`
- `apps/realtime/vitest.config.ts` — Node-environment Vitest config
- `apps/realtime/.env.example` — Realtime service environment template
- `apps/realtime/src/env.ts` — `parseRealtimeEnv` / `getRealtimeEnv` Zod validation
- `apps/realtime/src/server.ts` — Minimal native Node HTTP `/health` server factory (`createHealthServer`)
- `apps/realtime/src/index.ts` — Fail-fast startup entrypoint with graceful shutdown
- `apps/realtime/src/__tests__/env.test.ts` — Unit tests for valid/invalid/missing realtime env vars
- `apps/realtime/src/__tests__/server.test.ts` — Unit/integration test for `GET /health` and `404` handling
- `apps/web/package.json` — `@repo/web` manifest (Next.js App Router, React, Tailwind CSS v4, shadcn deps, Zod, Vitest/RTL, Playwright)
- `apps/web/tsconfig.json` — Next.js TypeScript config extending `tsconfig.base.json` with `@/*` alias
- `apps/web/postcss.config.mjs` — PostCSS config with `@tailwindcss/postcss`
- `apps/web/components.json` — `shadcn/ui` CLI configuration targeting `src/app/globals.css` and `@/*` aliases
- `apps/web/next.config.ts` — Next.js config applying `buildSecurityHeaders`, remote image hosts, and `transpilePackages`
- `apps/web/.env.example` — Web app environment template
- `apps/web/src/lib/utils.ts` — `cn()` class-merge utility (`clsx` + `tailwind-merge`)
- `apps/web/src/lib/env.ts` — `parseWebEnv` / `getWebEnv` Zod validation separating server and `NEXT_PUBLIC_*` vars
- `apps/web/src/lib/security-headers.ts` — Pure `buildSecurityHeaders({ isProd, realtimeUrl })` CSP & security header builder
- `apps/web/src/components/ui/button.tsx` — Baseline `shadcn/ui` `Button` primitive
- `apps/web/src/app/globals.css` — Tailwind CSS v4 entrypoint with Light/Dark Facebook-inspired blue + neutral tokens
- `apps/web/src/app/layout.tsx` — Root App Router layout with semantic structure and baseline metadata
- `apps/web/src/app/page.tsx` — Minimal responsive smoke-test landing page using Tailwind, `Button`, and `@repo/shared`
- `apps/web/src/app/api/health/route.ts` — `GET /api/health` route handler returning `200 OK` JSON with `Cache-Control: no-store`
- `apps/web/vitest.config.ts` — Vitest config (`jsdom`, `@vitejs/plugin-react`, `@/*` alias)
- `apps/web/vitest.setup.ts` — Testing Library `jest-dom` setup
- `apps/web/src/__tests__/env.test.ts` — Unit tests for `parseWebEnv` (valid, invalid URLs, missing vars, no value leakage)
- `apps/web/src/__tests__/security-headers.test.ts` — Unit tests for `buildSecurityHeaders` (dev vs prod HSTS, CSP directives, realtime WS origin derivation, no prod `unsafe-eval`)
- `apps/web/src/__tests__/health-route.test.ts` — Route handler test for `GET /api/health`
- `apps/web/src/__tests__/home-page.test.tsx` — React Testing Library test rendering `/` and verifying baseline UI & `Button`
- `apps/web/playwright.config.ts` — Playwright config with `desktop-chromium` (`Desktop Chrome`) and `mobile-chromium` (`Pixel 5`)
- `apps/web/e2e/smoke.spec.ts` — E2E smoke tests verifying `/` rendering, console cleanliness, zero mobile overflow, and live HTTP security headers on `/` and `/api/health`

### Modify
- `.gitignore` — Add Playwright artifacts (`playwright-report/`, `test-results/`, `blob-report/`, `playwright/.cache/`) and ensure `.env.example` stays tracked
- `.agentic/config.yaml` — Populate `commands.test` (`pnpm test`), `commands.lint` (`pnpm lint`), `commands.typecheck` (`pnpm typecheck`), and `commands.build` (`pnpm build`)

## 3. Data & Migration Plan
None. No database tables, migrations, or PostgreSQL drivers are introduced in `P1-S1` (deferred to `P1-S2`).

## 4. Verification & Test Strategy

| Acceptance Criterion (`spec.md` §6) | Automated Verification |
|---|---|
| 1. `pnpm-workspace.yaml` & `@repo/*` pure `pnpm` workspace with `@repo/shared` linked in `apps/web` and `apps/realtime` | `pnpm install`, `pnpm typecheck`, `pnpm build`, and imports in `apps/web/src/lib/env.ts`, `apps/web/src/app/page.tsx`, `apps/realtime/src/env.ts` |
| 2. `apps/web` `src/` layout + Next.js App Router + Tailwind v4 + shadcn/ui + `/` and `/api/health` | `apps/web/src/__tests__/home-page.test.tsx`, `apps/web/src/__tests__/health-route.test.ts`, `pnpm build`, `apps/web/e2e/smoke.spec.ts` |
| 3. `.env.example` files + incremental fail-fast secret-free Zod validation | `packages/shared/src/__tests__/env.test.ts`, `apps/web/src/__tests__/env.test.ts`, `apps/realtime/src/__tests__/env.test.ts` |
| 4. Enforcing static CSP + security headers on all routes (`HSTS`/`upgrade-insecure-requests` prod-only, no prod `unsafe-eval`) | `apps/web/src/__tests__/security-headers.test.ts` (unit dev/prod matrix) + `apps/web/e2e/smoke.spec.ts` (live HTTP header assertions on `/` & `/api/health`) |
| 5. `pnpm install`, `typecheck`, `lint`, `build`, and `test` pass cleanly on Windows | Executed via `atool verify P1-S1 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) |
| 6. `pnpm test:e2e` passes Playwright Chromium desktop + mobile smoke tests | `pnpm test:e2e` running `desktop-chromium` and `mobile-chromium` projects in `apps/web/e2e/smoke.spec.ts` |
| 7. `.agentic/config.yaml` verify commands configured and passing | `atool verify P1-S1 --json` returning exit code `0` across all configured checks |
