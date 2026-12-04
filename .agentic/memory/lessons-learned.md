# Lessons Learned

> Accumulated gotchas, debugging insights, and workflow notes across sessions.
> Add entries via `atool memory add lessons-learned --title "..." --body "..."`.

## Better Auth v1.7 Drizzle/UUIDv7, RTL Cleanup & Playwright Port Isolation

- **Date:** 2026-12-01

1) Better Auth v1.7 SecondaryStorage requires get, set, delete, getAndDelete, and increment, and must be lazily initialized via getAuth() so next build does not require runtime DB/Redis/auth secrets. 2) Pass explicit field metadata to inferAdditionalFields(...) in browser authClient to type custom fields like username without importing server modules. 3) Register afterEach(cleanup) in apps/web/vitest.setup.ts since Vitest globals are disabled. 4) Run Playwright against a dedicated port (3100, reuseExistingServer: false) with waitUntil: 'load' and prefetch={false} on API links to avoid colliding with a local port-3000 dev server or stalling on Next.js 16 RSC prefetch streams.

## Better Auth Session Cache Refresh, React 19 Theme Store & RSC Helper Boundaries

- **Date:** 2026-12-02

1) When updating user fields (e.g., users.theme_preference) while Better Auth secondaryStorage is enabled, update the cached ba:session:<token> JSON payload in place (preserving TTL) rather than deleting the key so active sessions stay authenticated and immediately reflect the new field. 2) Implement client ThemeProvider with React 19 useSyncExternalStore + a static inline <head> boot script (avoiding cookies() in RootLayout to keep public routes static/ISR and avoiding react-hooks/set-state-in-effect lint errors). 3) Keep pure utility helpers like getUserInitials in server/client-neutral lib modules instead of 'use client' UI files so Next.js Server Components can invoke them without RSC boundary errors.

## Disable Better Auth Internal Rate Limiter When Using Dedicated Redis Limiter

- **Date:** 2026-12-03

Better Auth 1.7 auto-enables its built-in rate limiter (max 3/10s with X-Retry-After) in NODE_ENV=production even though it is off in development/test. Set rateLimit: { enabled: false } in createAuth so apps/web's Redis sliding-window limiter in auth-route-handler.ts remains the single authoritative limiter returning standard Retry-After headers across dev, test, and prod.

## FIX-001: Keep Root Route Aligned with Primary App Entry & SEO Sitemap

- **Date:** 2026-12-04
- **Tags:** bugfix

Early foundation scaffolding left an unauthenticated static landing page at / while the Newsfeed lived at /feed and all auth redirects/nav links targeted /feed. Moving Newsfeed to /, permanently redirecting legacy /feed (308 -> /), omitting redundant ?callbackUrl=%2F on root auth redirects, guarding exact root matching in isNavItemActive, adding prefetch={false} on PublicHeader's / link, and removing authenticated / from sitemap.xml eliminated the landing page leak while preserving public /u/* and /posts/* SEO and all auth/redirect guards.

## FIX-003: Prefer Native nextjs-toploader Progressive Crawl Over Custom Indeterminate Wrappers

- **Date:** 2026-12-04
- **Tags:** bugfix

Configuring @bprogress/next with indeterminate:true, trickle:false, and full-width CSS tracks/bars (plus 100% static reduced-motion fallback) produced a full-width top bar instead of realistic left-to-right progressive loading. Mount NextTopLoader directly in apps/web/src/app/layout.tsx with color=var(--primary), height=3, showSpinner=false, and showForHashAnchor=false, and use nextjs-toploader/app useRouter directly on cross-page components. Keep a test-only CJS->ESM mock bridge for nextjs-toploader/app in apps/web/vitest.setup.ts so isolated Vitest tests mocking next/navigation continue to work without custom production wrappers.
