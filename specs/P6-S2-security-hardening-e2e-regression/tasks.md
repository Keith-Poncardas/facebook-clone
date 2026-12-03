# Implementation Tasks: P6-S2 — E2E Regression Suite, Security Verification & Production Readiness

- [x] Task 1: Apply runtime & container hardening (`poweredByHeader: false` in `apps/web/next.config.ts`, `PORT` fallback in `apps/realtime/src/env.ts` + unit tests, updated `apps/realtime/.env.example`, and production non-root `apps/realtime/Dockerfile` + `.dockerignore`)
- [x] Task 2: Create unit/static security audit suite (`apps/web/src/__tests__/security-hardening.test.ts`) verifying production CSP/HSTS/security headers, `poweredByHeader: false`, `sanitizeError`, and zero server-secret references in `'use client'` modules
- [x] Task 3: Create live Playwright security verification E2E suite (`apps/web/e2e/security-hardening.spec.ts`) covering headers, unauthenticated `401`, CSRF `403`, magic-byte upload rejection, authorization & subtree reply-lock bypass denial, live realtime CORS & token rejection, Redis `429` + `Retry-After` rate limiting, and sanitized errors
- [x] Task 4: Write `docs/security/security-verification-checklist.md`, `docs/deployment/production-runbook.md`, updated `docs/architecture/overview.md`, and root `README.md`
- [x] Task 5: Execute all 4 workspace live integration test suites (`db`, `shared`/Redis, `realtime`, `web`) and the complete multi-viewport Playwright E2E regression suite (all 13 specs across desktop + mobile), fixing any regressions or flakiness
- [x] Task 6: Run `atool verify P6-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) confirming clean exit code `0` across all workspaces
