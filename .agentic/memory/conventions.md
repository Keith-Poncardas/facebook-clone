# Project Conventions

> Coding standards, naming rules, error handling patterns, and repository conventions.
> Add entries via `atool memory add conventions --title "..." --body "..."`.

## Monorepo Package Scope, Pure pnpm Scripts & Tooling Versions

- **Date:** 2026-12-01

Use @repo/* workspace packages (@repo/web, @repo/realtime, @repo/db, @repo/shared) orchestrated via pure pnpm scripts (no Turborepo). Keep TypeScript on 5.9.x (compatible with typescript-eslint v8 and Next.js 16) and ESLint on 9.x (compatible with eslint-config-next v16 peer deps). Approve native build scripts explicitly in pnpm-workspace.yaml (e.g., esbuild). Keep all package.json scripts cross-platform (Windows PowerShell + Linux CI) with no inline POSIX env syntax.

## Incremental Zod Env Validation & Security Header Helpers

- **Date:** 2026-12-01

Format Zod environment errors via @repo/shared formatZodEnvError so missing/invalid variable names are reported clearly without ever echoing raw secret values. Each spec adds its required env vars incrementally while .env.example documents all planned vars grouped by phase. Keep security HTTP headers and static CSP in apps/web/src/lib/security-headers.ts (buildSecurityHeaders) so headers are unit-tested for dev vs prod and preserve static/ISR caching for public SEO pages.

## Drizzle ORM Schema, Public User Projection & Isolated DB Integration Tests

- **Date:** 2026-12-01

Keep Drizzle schema map in packages/db/src/schema/index.ts strictly limited to Drizzle tables, enums, and relations (exclude helper constants like PUBLIC_USER_COLUMNS). Always use PUBLIC_USER_COLUMNS for unauthenticated/public profile queries so email and account metadata are never leaked. Use @neondatabase/serverless Pool (not HTTP) for Neon connections to preserve interactive transactions and FOR UPDATE locks. Isolate destructive PostgreSQL integration tests via TEST_DATABASE_URL requiring a *_test database name and separate vitest.integration.config.ts (pnpm db:test:integration).

## Shared Browser vs Server Split, Error Sanitization & CSRF Protection

- **Date:** 2026-12-01

Keep @repo/shared root export strictly browser-safe (pure TypeScript + Zod: domain constants, validation schemas, Redis keyspace builders, realtime contracts, AppError/sanitizeError) and isolate Node/Redis code (ioredis client, Lua sliding-window rate limiter, structured logger) under @repo/shared/server with serverExternalPackages: ['ioredis'] in apps/web/next.config.ts. Order Vite/Vitest resolve.alias arrays with @repo/shared/server before @repo/shared to prevent prefix collisions. Use apps/web/src/lib/csrf.ts (exact URL.origin match) and apps/web/src/lib/api-error.ts (handleApiError/createRateLimitResponse with Cache-Control: no-store) on all state-changing API routes.
