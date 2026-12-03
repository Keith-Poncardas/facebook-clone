# Implementation Plan: P2-S2 — Mobile-First & Desktop Responsive Shell + Light/Dark Theme

## 1. Technical Approach

### 1.1 Architectural Boundaries & Reuse
- **Shared Contracts (`@repo/shared`):** Reuse existing `APP_NAME`, `THEME_PREFERENCES`, `ThemePreference`, `themePreferenceSchema`, and `AppError` without duplicating constants or enums.
- **Database & Cache (`@repo/db`, `@repo/shared/server`):** Reuse the existing `users.theme_preference` (`theme_preference_enum`) column and `sessions` table from `P1-S2` (no new migrations). When `PATCH /api/me/theme` updates `users.theme_preference` in PostgreSQL, invalidate active Better Auth session cache entries (`ba:session:<token>`) for that user in Redis (best-effort) so subsequent `getServerSession()` and `GET /api/me` calls immediately reload fresh user state from PostgreSQL.
- **Security & Error Handling (`apps/web/src/lib/`):** Follow established `P1-S3` / `P2-S1` conventions:
  - Use `assertSameOrigin(request)` (`csrf.ts`) and `requireApiSession(request.headers)` (`auth-guards.ts`) on `PATCH /api/me/theme`.
  - Route all errors through `handleApiError` (`api-error.ts`) and return `Cache-Control: no-store`.
  - Keep `RootLayout` free of dynamic `cookies()` calls so future public SEO routes (`/`, `/u/[username]`, `/posts/[id]`) retain full static/ISR caching compatibility.
  - Keep the pre-hydration theme boot script in `RootLayout` strictly static (zero dynamic user interpolation) and fully compliant with the static CSP in `apps/web/src/lib/security-headers.ts`.
- **UI & Design Tokens (`apps/web/src/app/globals.css`, `shadcn/ui`):**
  - Build on the Facebook-inspired Light & `.dark` OKLCH CSS variables already configured in `apps/web/src/app/globals.css` (`--background`, `--card`, `--primary`, `--muted`, `--border`, etc.) with Tailwind CSS v4 `@custom-variant dark (&:is(.dark *))`.
  - Add accessible Radix UI primitives (`@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-avatar`) matching `apps/web/src/components/ui/button.tsx` conventions (`cn`, `cva`, `lucide-react`).
  - `workflow.design.enabled` is `false` (no preferred design skill configured in `.agentic/config.yaml`); follow `docs/context/project-context.md` Section 4.11 visual direction.

### 1.2 Theme System Architecture (Zero-FOUC + Cross-Session Sync)
1. **Pure Theme Utilities (`apps/web/src/lib/theme.ts`):**
   - `THEME_STORAGE_KEY = 'sb_theme'`, `THEME_COOKIE_NAME = 'sb_theme'`, `THEME_COOKIE_MAX_AGE = 31536000`.
   - `parseThemePreference(value)` strictly validates `'light' | 'dark' | 'system'`.
   - `readThemeFromCookie(cookieString)` safely extracts and validates `sb_theme`.
   - `resolveTheme(preference, systemPrefersDark)` resolves `'system'` to `'light' | 'dark'`.
   - `serializeThemeCookie(preference, isHttps)` generates `sb_theme=<val>; Path=/; Max-Age=31536000; SameSite=Lax[; Secure]`.
   - `buildThemeBootScript()` returns a compact, deterministic, constant IIFE script that reads `localStorage` (wrapped in `try/catch`), falls back to `document.cookie`, defaults to `'system'`, evaluates `window.matchMedia('(prefers-color-scheme: dark)').matches`, and synchronously updates `document.documentElement.classList` and `document.documentElement.style.colorScheme` before first paint.
   - `buildAccountThemeSyncScript(accountTheme)` returns a strictly allowlisted inline snippet (only emitting one of 3 hardcoded literal strings) used inside `AppShell` so a brand-new browser session with empty `localStorage`/cookie adopts the authenticated user's persisted PostgreSQL theme before paint as well.
2. **Client `ThemeProvider` & `ThemeToggle` (`apps/web/src/components/theme/`):**
   - `ThemeProvider` manages `{ theme, resolvedTheme, mounted, isSyncing, setTheme, setAccountSync, syncAccountTheme }`.
   - Subscribes to `matchMedia('(prefers-color-scheme: dark)')` `change` events while `theme === 'system'`.
   - When `setTheme(next)` is called: immediately applies DOM `.dark` + `colorScheme`, writes `localStorage` + `sb_theme` cookie, and if authenticated (`accountSyncEnabled`), issues `PATCH /api/me/theme` with `{ themePreference: next }` (failing gracefully without breaking UI if offline).
   - `ThemeToggle` supports two variants:
     - `variant="dropdown"` (default): compact icon button opening a `DropdownMenu` with `DropdownMenuRadioGroup` (`Light`, `Dark`, `System`) for desktop navbar, mobile top bar, and public/auth headers.
     - `variant="segmented"`: 3-option inline button group (`Light`, `Dark`, `System`) with `aria-pressed` for the mobile slide-out drawer (and future `/settings`).
3. **Theme Persistence Endpoint (`apps/web/src/lib/theme-route-handler.ts`, `apps/web/src/app/api/me/theme/route.ts`):**
   - Factory `createThemeRouteHandler(deps)` accepts injectable `assertSameOrigin`, `requireApiSession`, `updateUserTheme`, and `invalidateSessionCache` for clean unit testing without DB/Redis, while `route.ts` wires live `@repo/db` (`users`, `sessions`) and `@repo/shared/server` Redis.
   - On success, returns `200 OK` `{ themePreference }` with `Cache-Control: no-store` and sets the `sb_theme` cookie (`SameSite=Lax`, `Path=/`, `Max-Age=31536000`, `Secure` when HTTPS).

### 1.3 Responsive `AppShell` Architecture
- **Shared Navigation Config (`apps/web/src/components/layout/nav-items.ts`):**
  - Centralizes canonical routes (`Feed` `/feed`, `Friends` `/friends`, `Messages` `/messages`, `Notifications` `/notifications`, `Search` `/search`, `Profile` `/u/[username]`, `Settings` `/settings`), active-path matching (`isNavItemActive(pathname, href)`), badge formatting (`formatBadgeCount(count)` → `1..99`, `99+`), and `prefetch` flag (`false` for routes arriving in `P2-S4`–`PHASE-5`, `true` for `/feed`).
- **Component Structure (`apps/web/src/components/layout/`):**
  - `app-shell.tsx`: Main responsive shell client component accepting `{ user: AppShellUser, children, leftSidebar?, rightSidebar?, unreadMessagesCount?, unreadNotificationsCount? }`.
    - Renders skip-to-content link (`<a href="#main-content">Skip to main content</a>`).
    - Renders `<DesktopNavbar />` (`hidden md:block`, sticky `h-14` 3-zone header: brand + search trigger, center primary tabs with `aria-current="page"` and badge pills, right `ThemeToggle` + `Avatar` account `DropdownMenu`).
    - Renders `<MobileTopBar />` (`md:hidden`, sticky `h-14` header: brand link, search button, compact `ThemeToggle`, menu drawer button — all `>= 44×44px`).
    - Renders responsive body container (`mx-auto w-full max-w-[1440px] overflow-x-clip px-3 py-4 sm:px-4 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-6 xl:grid-cols-[260px_minmax(0,1fr)_288px]`):
      - Left sticky `<aside aria-label="Primary sidebar">` (`hidden lg:block`): profile card + vertical navigation list (or custom `leftSidebar` slot).
      - Center `<main id="main-content" className="mx-auto w-full max-w-2xl min-w-0 pb-20 md:pb-6">`: `{children}`.
      - Right sticky `<aside aria-label="Secondary sidebar">` (`hidden xl:block`): default Discover/Contacts preview card (or custom `rightSidebar` slot).
    - Renders `<MobileBottomNav />` (`md:hidden`, fixed bottom bar with 5 `>= 44×44px` controls: Feed, Friends, Messages, Notifications, Menu).
    - Renders `<MobileMenuDrawer />` using `Dialog` (`side="right"` slide-out sheet) containing user summary card, full navigation links, `<ThemeToggle variant="segmented" />`, and `<SignOutButton />`.
  - `public-header.tsx`: Lightweight top-right utility bar with `<ThemeToggle />` mounted on `/`, `/auth/sign-in`, and `/auth/sign-up` so unauthenticated visitors can toggle and persist Light/Dark/System mode cleanly.

## 2. Planned File Changes

### Create
- `apps/web/src/lib/theme.ts` — Pure theme parsing, cookie helpers, resolution logic, and static anti-FOUC boot / account sync script builders.
- `apps/web/src/lib/theme-route-handler.ts` — Injectable `PATCH /api/me/theme` route handler + Redis session cache invalidation helper (`invalidateUserSessionCache`).
- `apps/web/src/app/api/me/theme/route.ts` — Next.js App Router `PATCH /api/me/theme` endpoint wiring Drizzle + Redis + Better Auth session guards.
- `apps/web/src/components/ui/dialog.tsx` — Reusable Radix `Dialog` supporting centered modal and slide-out sheet (`side="right" | "left"`) variants.
- `apps/web/src/components/ui/dropdown-menu.tsx` — Reusable Radix `DropdownMenu` with radio items, labels, and separators.
- `apps/web/src/components/ui/avatar.tsx` — Reusable Radix `Avatar`, `AvatarImage`, `AvatarFallback`, and `getUserInitials()` helper.
- `apps/web/src/components/ui/skeleton.tsx` — Reusable reduced-motion-safe `Skeleton` loading placeholder.
- `apps/web/src/components/ui/empty-state.tsx` — Reusable `EmptyState` container component.
- `apps/web/src/components/theme/theme-provider.tsx` — Client `ThemeProvider` context, `useTheme()` hook, and `ThemeAccountSync` component.
- `apps/web/src/components/theme/theme-toggle.tsx` — `ThemeToggle` (`dropdown` and `segmented` variants) for Light / Dark / System switching.
- `apps/web/src/components/layout/nav-items.ts` — Canonical navigation item definitions, active-state matching, and badge formatting utilities.
- `apps/web/src/components/layout/app-shell.tsx` — Purpose-built mobile-first & desktop 3-column `AppShell` (desktop navbar, mobile top bar, left/right sidebars, bottom nav, and slide-out drawer).
- `apps/web/src/components/layout/public-header.tsx` — Compact unauthenticated header utility bar exposing `ThemeToggle` on landing/auth pages.
- `apps/web/src/__tests__/theme.test.ts` — Unit tests for `theme.ts` parsing, cookie serialization, boot script safety, and `nav-items.ts` helpers.
- `apps/web/src/__tests__/theme-route.test.ts` — Unit tests for `PATCH /api/me/theme` (CSRF `403`, auth `401`, invalid JSON/enum `400`, valid `200` + cookie + session cache invalidation).
- `apps/web/src/__tests__/theme-provider.test.tsx` — Component tests for `ThemeProvider` and `ThemeToggle` (`localStorage`/cookie persistence, `matchMedia` system updates, authenticated `PATCH /api/me/theme` sync, and graceful offline handling).
- `apps/web/src/__tests__/ui-primitives.test.tsx` — Component tests for `Dialog` (modal + drawer + Escape), `DropdownMenu`, `Avatar` (initials fallback), `Skeleton`, and `EmptyState`.
- `apps/web/src/__tests__/app-shell.test.tsx` — Component tests for `AppShell` semantic landmarks, active route indicators, badge capping (`99+`), mobile drawer toggle, and privacy boundary (no email rendered).
- `apps/web/src/__tests__/theme.integration.test.ts` — Live PostgreSQL + Redis integration test verifying `PATCH /api/me/theme` persists `users.theme_preference` and immediately reflects on subsequent `GET /api/me` / `requireApiSession()` calls.
- `apps/web/e2e/shell-theme.spec.ts` — Multi-viewport (`desktop-chromium` + `mobile-chromium`) Playwright E2E suite verifying mobile bottom nav & drawer, desktop top navbar & 3-column layout, zero horizontal overflow, zero-FOUC reload persistence, and authenticated cross-session theme restoration in a fresh browser context.

### Modify
- `apps/web/package.json` — Add `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, and `@radix-ui/react-avatar` dependencies.
- `apps/web/src/app/layout.tsx` — Inject static anti-FOUC theme boot `<script>` in `<head>` and wrap `{children}` in `<ThemeProvider>`.
- `apps/web/src/app/globals.css` — Add safe-area / reduced-motion utility tweaks if needed while preserving existing Light & `.dark` palette tokens.
- `apps/web/src/app/feed/page.tsx` — Render authenticated `/feed` inside `<AppShell>` with safe `AppShellUser` projection (excluding `email`) and clean `EmptyState` + `Skeleton` preview ready for `P3-S3`.
- `apps/web/src/app/page.tsx` — Include `<PublicHeader />` (`ThemeToggle`) while preserving existing landing page content and tests.
- `apps/web/src/app/auth/sign-in/page.tsx` & `apps/web/src/app/auth/sign-up/page.tsx` — Include `<PublicHeader />` (`ThemeToggle`) on auth pages.
- `apps/web/src/__tests__/home-page.test.tsx` — Wrap `HomePage` render in `ThemeProvider` if required by `PublicHeader` (`ThemeToggle`).

## 3. Data & Migration Plan
- **None.** `users.theme_preference` (`theme_preference_enum`: `'system' | 'light' | 'dark'`, default `'system'`) and `sessions` already exist in `packages/db` from `P1-S2`. No DDL or Drizzle migrations are needed.

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Method & Automated Tests |
|---|---|
| **AC-1 (Mobile-First Shell & Zero Overflow)** | `app-shell.test.tsx` (mobile nav landmarks, drawer open/close, SignOut & theme controls) + Playwright `shell-theme.spec.ts` on `mobile-chromium` (`Pixel 5`, `393×851`) asserting fixed bottom nav visible, desktop top navbar hidden, touch targets `>= 44×44px`, drawer opens/closes via click & Escape, and `scrollWidth <= clientWidth`. |
| **AC-2 (Desktop Top Navbar & 3-Column Layout)** | `app-shell.test.tsx` (desktop landmarks, `aria-current="page"`, badge `99+`, account dropdown) + Playwright `shell-theme.spec.ts` on `desktop-chromium` (`1280×800`) asserting sticky top navbar, left/right sidebars, centered main column visible, mobile bottom nav hidden, and `scrollWidth <= clientWidth`. |
| **AC-3 (Light/Dark/System Zero-FOUC Persistence)** | `theme.test.ts` (boot script evaluation, cookie/storage parsing) + `theme-provider.test.tsx` (`matchMedia` live updates, local persistence) + Playwright `shell-theme.spec.ts` toggling Dark/Light, verifying `html.dark` at `domcontentloaded` (before full hydration) across `page.reload()` and OS color-scheme emulation in `system` mode. |
| **AC-4 (Authenticated Cross-Session Theme Sync API)** | `theme-route.test.ts` (`403` CSRF, `401` unauth, `400` invalid enum, `200` valid + cache invalidation) + `theme.integration.test.ts` (live PostgreSQL `users.theme_preference` + Redis cache invalidation + `requireApiSession()` consistency) + Playwright `shell-theme.spec.ts` signing up, setting Dark mode, opening a fresh browser context with empty storage, signing in, and verifying Dark mode restores automatically. |
| **AC-5 (Reusable `shadcn/ui` Primitives)** | `ui-primitives.test.tsx` verifying `Dialog`, `DropdownMenu`, `Avatar` (with initials fallback), `Skeleton`, and `EmptyState`, plus integration on `/feed` and `AppShell`. |
| **AC-6 (Accessibility & Security Boundaries)** | `app-shell.test.tsx` & `theme.test.ts` asserting semantic landmarks, skip-to-content link, `aria-current="page"`, no `email` passed to `AppShell`, static CSP-safe boot script; Playwright asserts zero `console.error` / `pageerror` / hydration warnings across all tested routes. |
| **AC-7 (Automated Test Coverage)** | Full `atool verify P2-S2 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), live `pnpm web:test:integration`, and `pnpm test:e2e` across desktop and mobile projects. |
