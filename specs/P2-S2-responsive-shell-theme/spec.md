---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T03:21:45Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P2-S2 — Mobile-First & Desktop Responsive Shell + Light/Dark Theme

## 1. Traceability
- **Roadmap Phase:** `PHASE-2` (*Authentication, Profiles, Theme & App Shell*)
- **Specification ID:** `P2-S2` (`responsive-shell-theme`)
- **Depends On:** `P2-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.11 (Theme Support, Responsive Design & Visual Direction — Light/Dark persistence without hydration flash, purpose-built mobile & desktop layouts, Facebook-inspired Tailwind CSS + shadcn/ui palette)
  - `docs/context/project-context.md` Section 5 (Technology Stack & Architectural Constraints — Next.js App Router, Tailwind CSS + shadcn/ui, mandatory multi-layer automated testing)
  - `docs/context/project-context.md` Section 7.1 (Security — CSRF origin validation, server-side Zod validation, CSP compliance, sanitized API errors)
  - `docs/database/architecture.md` Section 2.1 (`users.theme_preference` enum: `'system' | 'light' | 'dark'`, default `'system'`)
  - `docs/roadmap/roadmap.yaml` (`P2-S2`)

## 2. Objective & Scope

### Objective
Deliver the Facebook-inspired responsive application shell (`AppShell`), zero-FOUC Light/Dark/System theme system (persisted across reloads via `localStorage` + cookie and synced to `users.theme_preference` for authenticated users), and core reusable `shadcn/ui` primitives (`dialog`, `dropdown-menu`, `avatar`, `skeleton`, `empty-state`) in `apps/web`.

### In Scope
- **Zero-FOUC Theme System (`apps/web/src/lib/theme.ts`, `apps/web/src/components/theme/`):**
  - Deterministic inline pre-hydration boot script rendered in `RootLayout` `<head>` that resolves the user's persisted theme (`'light' | 'dark' | 'system'`) from `localStorage` (`sb_theme`) with `sb_theme` cookie fallback and `prefers-color-scheme: dark` media query resolution, applying/removing `.dark` on `<html>` and setting `document.documentElement.style.colorScheme` synchronously before first paint.
  - Keeps `RootLayout` free of dynamic `cookies()` calls so future public SEO routes (`/`, `/u/[username]`, `/posts/[id]`) retain full static/ISR caching compatibility.
  - `ThemeProvider` React context exposing `{ theme, resolvedTheme, setTheme, isSyncing }` supporting `'light'`, `'dark'`, and `'system'`, reacting live to OS `prefers-color-scheme` changes when set to `'system'`, and syncing `localStorage` + `sb_theme` cookie on changes.
  - Authenticated cross-session sync: when `AppShell` mounts with an authenticated user's `users.theme_preference` from PostgreSQL (e.g., on a fresh browser or new session without local preference), it reconciles the active theme to match the account's persisted preference; when an authenticated user changes theme via `ThemeToggle`, it applies optimistically and calls `PATCH /api/me/theme` to persist `users.theme_preference`.
  - `ThemeToggle` component supporting Light / Dark / System selection (both dropdown icon-button variant for navbar/public headers and inline segmented selector variant for mobile drawer/settings).
- **Theme Persistence API (`apps/web/src/app/api/me/theme/route.ts`):**
  - `PATCH /api/me/theme` guarded by `assertSameOrigin(request)` and `requireApiSession(request.headers)`, validated with `@repo/shared` `themePreferenceSchema`, updating `users.theme_preference` in PostgreSQL and keeping the active session user payload consistent so subsequent reloads/sessions reflect the new theme immediately.
- **Responsive `AppShell` (`apps/web/src/components/layout/`):**
  - **Mobile Layout (`< 768px` / below `md`):**
    - Compact sticky top header (`h-14`) with `APP_NAME` (`SocialBook`) brand link, Search link (`/search`), compact `ThemeToggle`, and slide-out Menu drawer button (`>= 44×44px` touch targets).
    - Full-width single-column `<main>` container with safe bottom padding (`pb-20`) and `min-w-0` / `overflow-x-clip` preventing horizontal overflow on narrow mobile viewports (`360px`–`430px`).
    - Fixed bottom navigation bar (`<nav aria-label="Mobile navigation">`) with 5 touch-friendly (`>= 44×44px`) controls: **Feed** (`/feed`), **Friends** (`/friends`), **Messages** (`/messages`, optional unread badge prop), **Notifications** (`/notifications`, optional unread badge prop), and **Menu** (triggers slide-out drawer).
    - Accessible **Slide-Out Menu Drawer** displaying user summary (`Avatar`, display name, `@username`, profile link `/u/[username]`), full navigation links (Feed, Friends, Messages, Notifications, Search / Discover, Settings), inline Light/Dark/System theme selector, and `SignOutButton`.
  - **Tablet (`768px` to `< 1280px`) & Desktop (`>= 1280px`) Layout:**
    - Sticky Facebook-inspired 3-zone top `<header>` (`h-14`):
      - **Left zone:** Brand logo/mark linking to `/feed` + search entry control linking to `/search`.
      - **Center zone:** Primary navigation tabs (`Feed`, `Friends`, `Messages`, `Notifications`) with clear active-route indicator (`aria-current="page"`) and optional badge counters (`unreadMessagesCount`, `unreadNotificationsCount`).
      - **Right zone:** `ThemeToggle` control + User account `DropdownMenu` triggered by `Avatar` (Profile `/u/[username]`, Settings `/settings`, Theme quick options, and Sign Out).
    - Balanced multi-column body layout:
      - **Left Sidebar (`<aside aria-label="Primary sidebar">`, visible `lg+`, sticky below navbar):** Authenticated user profile card (`Avatar` + name + `@username`), primary vertical nav shortcuts (Feed, Friends, Messages, Notifications, Search, Settings), and optional `leftSidebar` slot override.
      - **Center Main Column (`<main id="main-content">`, centered `max-w-2xl`, `min-w-0`):** Primary page content area.
      - **Right Sidebar (`<aside aria-label="Secondary sidebar">`, visible `xl+`, sticky below navbar):** Extensible `rightSidebar` slot with a clean default sidebar panel ready for Discover People (`P3-S4`) and Online Contacts (`P5-S1`/`P5-S2`).
  - **Skip-to-Content Link:** Keyboard-accessible `"Skip to main content"` link targeting `#main-content`.
  - **Canonical Links Without Console Noise:** Links to upcoming feature routes not yet created in `P2-S2` (`/friends`, `/messages`, `/notifications`, `/search`, `/u/[username]`, `/settings`) use their canonical paths with `prefetch={false}` so rendering `/feed` produces zero spurious 404 prefetch errors.
- **Reusable `shadcn/ui` Primitives (`apps/web/src/components/ui/`):**
  - `dialog.tsx` (`@radix-ui/react-dialog`): `Dialog`, `DialogTrigger`, `DialogPortal`, `DialogOverlay`, `DialogClose`, `DialogContent` (supporting centered modal and `side="right" | "left"` slide-out drawer variants), `DialogHeader`, `DialogFooter`, `DialogTitle`, `DialogDescription`.
  - `dropdown-menu.tsx` (`@radix-ui/react-dropdown-menu`): `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuGroup`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`.
  - `avatar.tsx` (`@radix-ui/react-avatar`): `Avatar`, `AvatarImage`, `AvatarFallback` plus deterministic `getUserInitials(name, username)` helper.
  - `skeleton.tsx`: `Skeleton` placeholder component honoring `prefers-reduced-motion`.
  - `empty-state.tsx`: `EmptyState` reusable container with icon slot, title, description, and optional action slot.
- **Page Integration:**
  - Mount `ThemeProvider` and the synchronous anti-FOUC theme boot script in `apps/web/src/app/layout.tsx`.
  - Upgrade `apps/web/src/app/feed/page.tsx` to render inside `AppShell` with an authenticated welcome/empty-feed state using `EmptyState` and `Skeleton` primitives.
  - Add a compact `ThemeToggle` on public/auth shell headers (`apps/web/src/app/page.tsx`, `/auth/sign-in`, `/auth/sign-up`) so unauthenticated visitors can test and persist Light/Dark/System mode before signing in.
- **Automated Tests:**
  - Unit & component tests (Vitest + Testing Library, DB-free) covering theme resolution & boot script safety, `ThemeProvider` / `ThemeToggle` persistence & `matchMedia` system updates, `PATCH /api/me/theme` (auth `401`, CSRF `403`, invalid enum `400`, valid `200`), `AppShell` mobile/desktop landmarks & active states, and all 5 new UI primitives (`Dialog`, `DropdownMenu`, `Avatar`, `Skeleton`, `EmptyState`).
  - Live PostgreSQL + Redis integration test (extending `apps/web` integration suite) verifying `PATCH /api/me/theme` persists `users.theme_preference` in PostgreSQL and is returned on subsequent authenticated `GET /api/me` requests (surviving session refresh/new requests).
  - Playwright E2E tests across both `desktop-chromium` (`1280×800`) and `mobile-chromium` (`Pixel 5` / `393×851`) verifying:
    - Zero horizontal overflow (`scrollWidth <= innerWidth`) on mobile and desktop viewports.
    - Mobile bottom nav + slide-out drawer open/close vs desktop top navbar + 3-column layout visibility.
    - Light/Dark theme switching persists across full page reloads without flash (`html.dark` present immediately at `DOMContentLoaded` and after hydration) and persists into a fresh browser context after signing in.

### Out of Scope
- Dedicated profile pages (`/u/[username]`), full profile/account settings pages (`/settings`), and avatar upload (`P2-S3`, `P2-S4`).
- Real Friends/Following lists (`/friends`), Post composer & Newsfeed items (`/feed` data), and Search/Discover queries (`/search`) (`PHASE-3`).
- Real-time Socket.IO connection, live unread counters, Messaging UI (`/messages`), and Notification dropdown/page (`/notifications`) (`PHASE-5`).
- Dynamic `sitemap.xml`, `robots.txt`, and public page Open Graph metadata (`P6-S1`).
- Modifying existing database schema or adding new migrations (`users.theme_preference` already exists from `P1-S2`).

## 3. Functional Requirements

1. **Theme Preference Resolution & Zero-FOUC Initialization:**
   - Allowed theme preference values are `'system'`, `'light'`, and `'dark'` (`THEME_PREFERENCES` from `@repo/shared`).
   - Storage keys: `localStorage` key `'sb_theme'` and cookie name `'sb_theme'`.
   - Before React hydrates, an inline `<script>` in `RootLayout` `<head>` MUST read the stored preference (`localStorage` first, falling back to `sb_theme` cookie, defaulting to `'system'`), resolve `'system'` via `window.matchMedia('(prefers-color-scheme: dark)').matches`, and synchronously apply or remove the `'dark'` class on `document.documentElement` along with `document.documentElement.style.colorScheme = 'dark' | 'light'`.
   - When `theme === 'system'`, `ThemeProvider` MUST listen for `prefers-color-scheme` changes and immediately update the resolved theme.
   - Changing the theme MUST update `document.documentElement`, `localStorage`, and the `sb_theme` cookie (`path=/; max-age=31536000; SameSite=Lax`, plus `Secure` when `window.location.protocol === 'https:'`) synchronously so immediate reloads show zero flash.

2. **Authenticated Theme Synchronization (`users.theme_preference`):**
   - When `ThemeProvider` / `AppShell` receives an authenticated user's `initialUserTheme` from PostgreSQL:
     - If no explicit client override exists in `localStorage`/`cookie` (e.g., a new session, cleared storage, or different device), the client MUST adopt `initialUserTheme` and persist it locally so subsequent loads in that browser have zero FOUC.
     - If the user actively toggles the theme while signed in, the UI updates optimistically and sends `PATCH /api/me/theme` with `{ themePreference }`.
   - If the `PATCH /api/me/theme` request fails (e.g., offline or transient error), the client keeps the local UI usable without crashing and logs a safe non-PII diagnostic; if it returns `401`, it does not enter an error loop.

3. **Mobile-First Navigation & Drawer (`< 768px`):**
   - Displays a sticky top mobile header (`h-14`) with brand title, quick search button, compact theme toggle, and menu drawer button.
   - Displays a fixed bottom navigation bar (`md:hidden`) with **Feed**, **Friends**, **Messages**, **Notifications**, and **Menu** controls, each having an accessible label and minimum `44×44px` interactive hit area.
   - Activating **Menu** opens the slide-out drawer (`Dialog` sheet variant) showing the signed-in user's avatar, display name, `@username`, navigation links (Profile, Feed, Friends, Messages, Notifications, Search, Settings), an inline Light/Dark/System theme switcher, and Sign Out button.
   - Pressing `Escape`, clicking the backdrop, or clicking a navigation item closes the drawer cleanly and restores focus.

4. **Desktop Top Navbar & 3-Column Shell (`>= 768px` / `>= 1024px` / `>= 1280px`):**
   - Displays a sticky 3-zone top navbar (`hidden md:flex`) with:
     - Left: `SocialBook` logo + Search entry link (`/search`).
     - Center: Primary navigation tabs (`Feed`, `Friends`, `Messages`, `Notifications`) highlighting the active route (`aria-current="page"`) and rendering numeric unread badges when `> 0` (capped at `99+`).
     - Right: `ThemeToggle` and User account `DropdownMenu` triggered by `Avatar` (showing user name, `@username`, links to `/u/[username]` and `/settings`, and Sign Out action).
   - Body container renders a responsive grid:
     - Single column on `< lg`, 2 columns (left sticky sidebar + centered main column) on `lg` (`>= 1024px`), and 3 columns (left sticky sidebar + centered `max-w-2xl` main column + right sticky sidebar) on `xl` (`>= 1280px`).
   - Supports optional `leftSidebar`, `rightSidebar`, `unreadMessagesCount`, and `unreadNotificationsCount` props so downstream phases (`PHASE-3`, `PHASE-5`) can inject real widgets without refactoring `AppShell`.

5. **Reusable `shadcn/ui` Primitives:**
   - `Dialog` supports both standard centered modals and slide-out side drawers with keyboard Escape dismissal, focus trapping, ARIA title/description wiring, and dark-mode contrast.
   - `DropdownMenu` supports keyboard arrow navigation, radio items (used by `ThemeToggle`), separators, and accessible menu semantics.
   - `Avatar` renders `AvatarImage` when a valid URL is provided and automatically falls back to `AvatarFallback` with `getUserInitials(name, username)`.
   - `Skeleton` provides composable pulse placeholders with `motion-reduce:animate-none`.
   - `EmptyState` renders consistent, centered empty-view messaging across Light and Dark modes.

## 4. Data & Interface Contracts

### 4.1 Database Entities (Existing — No Migration Required)
- **`users.theme_preference`** (`packages/db/src/schema/users.ts`):
  - Column type: `theme_preference_enum` (`'system' | 'light' | 'dark'`), `NOT NULL`, `DEFAULT 'system'`.
  - Updated via `PATCH /api/me/theme` (also updates `users.updated_at`).

### 4.2 API Endpoint Contract — `PATCH /api/me/theme`
- **Route:** `apps/web/src/app/api/me/theme/route.ts`
- **Headers Required:** Valid Better Auth session cookie + same-origin `Origin` (or `Referer`) header.
- **Request Body:**
  ```json
  {
    "themePreference": "dark"
  }
  ```
  Validated against `z.object({ themePreference: themePreferenceSchema })` (`'system' | 'light' | 'dark'`).
- **Responses (all with `Cache-Control: no-store`):**
  - `200 OK`: `{ "themePreference": "dark" }`
  - `400 Bad Request`: Sanitized `AppError` JSON on malformed JSON or unsupported theme value.
  - `401 Unauthorized`: Sanitized `AppError` JSON when unauthenticated.
  - `403 Forbidden`: Sanitized `AppError` JSON when cross-origin CSRF check fails.
- **Session Cache Consistency:** Updating `users.theme_preference` MUST also keep Better Auth's active session user record synchronized (via Better Auth's `updateUser` API or Redis session cache invalidation/refresh) so immediate subsequent calls to `GET /api/me` or `getServerSession()` return the updated `themePreference`.

### 4.3 Component & Hook Interfaces
- **`ThemeProvider` (`apps/web/src/components/theme/theme-provider.tsx`):**
  - Props: `{ children: React.ReactNode; defaultTheme?: ThemePreference }`
  - Hook `useTheme()`: returns `{ theme: ThemePreference; resolvedTheme: 'light' | 'dark'; setTheme: (next: ThemePreference) => void; syncAccountTheme: (accountTheme: ThemePreference) => void; isSyncing: boolean }`.
- **`AppShell` (`apps/web/src/components/layout/app-shell.tsx`):**
  - Props:
    ```ts
    export interface AppShellUser {
      id: string;
      name: string;
      username: string;
      image: string | null;
      themePreference: ThemePreference;
    }

    export interface AppShellProps {
      user: AppShellUser;
      children: React.ReactNode;
      leftSidebar?: React.ReactNode;
      rightSidebar?: React.ReactNode;
      unreadMessagesCount?: number;
      unreadNotificationsCount?: number;
    }
    ```

## 5. Edge Cases, Error Handling & Security

- **Corrupted or Restricted Storage:** If `localStorage` throws (e.g., private browsing quota/storage disabled) or contains an unexpected string (e.g., `"purple"`), both the inline boot script and `ThemeProvider` MUST safely ignore the invalid value, fall back to cookie or `'system'`, and never throw uncaught runtime errors.
- **Hydration Mismatch Prevention:** `<html lang="en" suppressHydrationWarning>` paired with deterministic client-side theme icon/label hydration (avoiding rendering mismatched resolved-theme text during SSR before mount) prevents React hydration warnings in dev and production.
- **CSP Compatibility:** The inline boot script in `RootLayout` is a static, constant string with zero dynamic interpolation of user input or headers, remaining fully compliant with the static CSP in `apps/web/src/lib/security-headers.ts` and eliminating any XSS vector.
- **CSRF & Auth Enforcement:** `PATCH /api/me/theme` strictly calls `assertSameOrigin(request)` before mutating state and `requireApiSession(request.headers)` so cross-origin forged requests and unauthenticated callers are rejected with `403` and `401` respectively.
- **Privacy Boundary:** `AppShellUser` intentionally omits `email` and other private account fields—only safe display metadata (`id`, `name`, `username`, `image`, `themePreference`) is passed into shell client components.
- **Long Names & Narrow Screens:** Long display names, long `@usernames`, and badge counts (`> 99` → `99+`) MUST truncate gracefully (`truncate`, `min-w-0`) so neither mobile (`360px`–`393px`) nor desktop layouts ever produce horizontal scrollbars.
- **Reduced Motion:** `Skeleton` animations and drawer/dialog transitions honor `prefers-reduced-motion`.

## 6. Acceptance Criteria

- [ ] **AC-1 (Mobile-First Shell & Zero Overflow):** On mobile viewports (`< 768px`, verified at `375px`/`393px`), `AppShell` renders the compact top bar, fixed bottom navigation bar with touch-friendly (`>= 44×44px`) controls, and an accessible slide-out menu drawer (with user summary, navigation links, inline theme switcher, and sign-out) with zero horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`).
- [ ] **AC-2 (Desktop Top Navbar & 3-Column Layout):** On desktop viewports (`>= 1280px`), `AppShell` renders the sticky 3-zone top navbar (brand + search entry, active-highlighted primary navigation tabs with badge support, theme toggle + avatar account dropdown) and a balanced 3-column layout (sticky left sidebar, centered `max-w-2xl` main column, sticky right sidebar) with zero horizontal overflow.
- [ ] **AC-3 (Light/Dark/System Zero-FOUC Persistence):** Switching between Light, Dark, and System modes updates `html.dark` and `colorScheme` immediately, persists via `localStorage` and `sb_theme` cookie across full page reloads without a visible light/dark theme flash (verified before hydration completes), and responds live to OS `prefers-color-scheme` changes in System mode.
- [ ] **AC-4 (Authenticated Cross-Session Theme Sync API):** `PATCH /api/me/theme` enforces CSRF same-origin (`403`), authentication (`401`), and Zod enum validation (`400`), persists `users.theme_preference` in PostgreSQL, keeps subsequent `GET /api/me` and `getServerSession()` calls immediately consistent, and restores the user's saved theme automatically in a new browser session with empty local storage.
- [ ] **AC-5 (Reusable `shadcn/ui` Primitives):** `dialog.tsx`, `dropdown-menu.tsx`, `avatar.tsx`, `skeleton.tsx`, and `empty-state.tsx` exist in `apps/web/src/components/ui/`, follow the Light/Dark CSS variable tokens in `globals.css`, support keyboard navigation and ARIA semantics, and are integrated into `AppShell` and `/feed`.
- [ ] **AC-6 (Accessibility & Security Boundaries):** `AppShell` provides semantic landmarks (`header`, `nav`, `main`, `aside`), a skip-to-content link, `aria-current="page"` on active navigation links, excludes private user fields (`email`) from shell client props, and produces zero hydration errors or CSP violations.
- [ ] **AC-7 (Automated Test Coverage):** All unit/component tests (`pnpm test`), typecheck, lint, production build (`atool verify P2-S2`), live PostgreSQL+Redis theme persistence integration tests (`pnpm web:test:integration`), and multi-viewport Playwright E2E tests (`pnpm test:e2e` across desktop and mobile) pass cleanly.
