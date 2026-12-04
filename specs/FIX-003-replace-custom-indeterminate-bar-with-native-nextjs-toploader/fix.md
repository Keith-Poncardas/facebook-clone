---
artifact: fix
status: approved
version: 2
updated_at: '2026-12-04T15:17:54Z'
upstream_hashes:
  project_context: b8eb80d24a2d0115778b3b89dbe84512b772f3c8b07b5a872a3f648f02fc75f0
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Bug Fix: FIX-003 — Replace Custom Indeterminate Bar with Native `nextjs-toploader`

## 1. Traceability & Context Links
- **Fix ID:** `FIX-003` (`kind: fix`, Phase: `FIXES`)
- **Related Spec / Feature:** `FEAT-005` (`IMPLEMENTED` — Global Top Navigation Indeterminate Progress Bar)
- **Affected Invariants:** `docs/context/project-context.md` v7 Section 4.11 (Light/Dark responsive UI), Section 5 (Simplicity-first engineering — avoid overengineering and unnecessary custom wrappers), Section 7.1 (`apps/web/src/lib/security-headers.ts` CSP `style-src 'self' 'unsafe-inline'` allows `nextjs-toploader`'s built-in style injection without CSP changes; `RootLayout` must remain static/ISR-safe). Zero database impact.

## 2. Verbatim Raw Bug Report
> `Hindi ko gusto yung progress bar loader dun sa top kasi meron akong existing project na meron ding ganito pero parang loading effect talaga sya, ito kasing naimplement natin is pag nag loload sya as in buong width na eh wala sya nung realistic or accurate progress talaga, i utilize mo yung next top loader wag ka na mag add ons kasi alam ko automatic na ung next top loader nayun eh kahit di ka nag mag custom ng kahit ano na nakaka apekto sa bahavior ng top loader, pero analayze mo parin root cause and paki fix hindi ganito ung desired kong output nagana sya pero buong width ung load`

## 3. Symptom & Reproduction
- **Observed Behavior:** When navigating between pages in `apps/web`, the top progress bar lights up across the full width of the viewport immediately as a flat/sweeping indeterminate overlay instead of starting from the left edge and smoothly crawling forward with a realistic progressive loading effect (and under OS reduced-motion settings it renders as a literal 100%-wide static solid bar).
- **Expected Behavior:** Navigating between pages displays the classic Next.js top progress bar (`nextjs-toploader`) that starts near the left edge (e.g., `8%`), smoothly crawls left-to-right while the destination page compiles/loads, and completes to `100%` and fades out automatically once the route renders—using `nextjs-toploader`'s built-in behavior directly without custom wrapper add-ons interfering with its lifecycle.
- **Reproduction Steps:**
  1. Open `apps/web` in the browser (Light or Dark mode).
  2. Click any internal navigation link (e.g., between `/`, `/friends`, `/messages`, `/notifications`, `/auth/sign-in`, `/auth/sign-up`).
  3. Observe the top `3px` bar: a full-width tinted track (`.bprogress .indeterminate`) and `width: 100%` `.inc`/`.dec` overlay spans the entire viewport immediately instead of crawling progressively from left to right.

## 4. Root Cause Analysis
- **Location:**
  - `apps/web/src/components/layout/navigation-progress-provider.tsx` (lines 11–21 `BPROGRESS_OPTIONS` & `NAVIGATION_PROGRESS_TEMPLATE`; lines 139–339 custom `NavigationProgressController`, custom document click/popstate listeners, `disableAutoStop()`, and custom `useNavigationRouter`)
  - `apps/web/src/app/globals.css` (lines 112–185 custom `.bprogress`, `.indeterminate`, `.inc`, `.dec` CSS rules)
  - `apps/web/package.json` (`@bprogress/next` dependency)
- **Why It Happens:**
  1. **Disabled progressive crawl (`indeterminate: true`, `trickle: false`):** `BPROGRESS_OPTIONS` in `navigation-progress-provider.tsx` (L14–21) configured `@bprogress/next` with `indeterminate: true`, `trickle: false`, and a custom HTML template that omitted `.bar` completely. As a result, `@bprogress/core` bypassed NProgress-style left-to-right incremental progress (`0.08 → crawl → 1.00`) and rendered only a looping indeterminate div.
  2. **Full-width CSS track & 100%-width elements:** In `apps/web/src/app/globals.css` (L122–139), `.bprogress .indeterminate` renders a full-viewport-width (`width: 100%`) tinted background immediately, while `.inc` and `.dec` are both `width: 100%` elements; additionally, when `prefers-reduced-motion: reduce` is enabled on Windows/browser (L175–185), `.inc` falls back to `width: 100%; transform: none; animation: none`, rendering a literal 100%-wide static solid bar across the entire top edge.
  3. **Unnecessary custom wrapper over native `nextjs-toploader`:** Instead of mounting `<NextTopLoader />` directly in `RootLayout` and letting `nextjs-toploader` handle NProgress progressive crawling, `<Link>` interception, and route completion automatically out of the box, `FEAT-005` introduced `@bprogress/next` with 339 lines of custom navigation/timer interception and 75 lines of custom CSS that replaced the progressive bar behavior.

## 5. Surgical Fix Plan & Scope Boundaries
### In Scope (Files & Changes)
- `apps/web/package.json` & `pnpm-lock.yaml`: Remove `@bprogress/next` and install `nextjs-toploader`.
- `apps/web/src/app/layout.tsx`: Replace `<NavigationProgressProvider>` with `<NextTopLoader color="var(--primary)" height={3} showSpinner={false} shadow="0 0 10px var(--primary), 0 0 5px var(--primary)" />` directly inside `<body>` (preserving `<ThemeProvider>`, zero custom wrappers, zero `cookies()`/`headers()` calls so static/ISR routes stay intact).
- `apps/web/src/components/layout/navigation-progress-provider.tsx`: Delete this custom wrapper file completely.
- `apps/web/src/app/globals.css`: Remove the entire custom `.bprogress` CSS block (lines 112–185) so `nextjs-toploader`'s native NProgress bar/crawl styles work untouched.
- Cross-page components (`app-shell.tsx`, `sign-in-form.tsx`, `sign-up-form.tsx`, `sign-out-button.tsx`, `contacts-widget.tsx`, `notifications-view.tsx`, `post-detail-view.tsx`, `delete-account-card.tsx`, `profile-social-panel.tsx`, `story-deep-link-view.tsx`): Replace `useNavigationRouter` with `nextjs-toploader/app`'s native `useRouter` directly (zero custom wrapper; `/search` live filter updates in `search-view.tsx` and refresh-only settings cards remain on plain `next/navigation` `useRouter`).
- `apps/web/src/__tests__/navigation-progress.test.tsx` & `apps/web/e2e/navigation-progress.spec.ts`: Update regression tests to verify `nextjs-toploader` mounts cleanly in `RootLayout`, shows progressive left-to-right crawling (`#nprogress .bar` with `< 100%` partial width via `translate3d`, no spinner, NOT a full-width overlay), completes and clears cleanly on route settle across desktop & mobile, and causes zero console/hydration errors.

### Out of Scope
- No custom DOM click listeners, custom timer wrappers, or custom CSS animation overrides on top of `nextjs-toploader`.
- No database, API, realtime, or CSP header changes.
- No unrelated UI or AppShell refactors.

## 6. Regression Test Plan & Verification Criteria
- [ ] Root cause resolved: `@bprogress/next`, `navigation-progress-provider.tsx`, and custom `.bprogress` CSS are removed, and `<NextTopLoader />` is mounted directly in `apps/web/src/app/layout.tsx` without custom lifecycle add-ons.
- [ ] During a delayed Next.js route transition on both desktop and mobile viewports, `#nprogress .bar` renders with a progressive partial-width left-to-right crawl (`translate3d` starting near `initialPosition` and advancing, NOT a full-width overlay) and cleanly completes/removes upon route render.
- [ ] Regression tests (Vitest + Playwright E2E) are updated and pass with zero console or hydration errors.
- [ ] `atool verify FIX-003 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) passes cleanly with zero regressions.

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
