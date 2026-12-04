---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-04T14:55:04Z'
upstream_hashes:
  project_context: b8eb80d24a2d0115778b3b89dbe84512b772f3c8b07b5a872a3f648f02fc75f0
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Feature Specification (Fast-Track): FEAT-005 — Global Top Navigation Indeterminate Progress Bar

## 1. Traceability & Context Impact Summary
- **Feature ID:** `FEAT-005` (`kind: feature`, Track: `Fast-Track` — Tier 1)
- **Roadmap Phase:** `FEATURES`
- **Depends On:** `P2-S2` (`IMPLEMENTED` — Mobile-First & Desktop Responsive Shell + Light/Dark Theme)
- **Project Context Delta:** `None` (aligns with `docs/context/project-context.md` v7 Section 4.11 responsive Light/Dark UI and Section 5 Next.js App Router + Tailwind CSS v4 stack; zero backend/domain rule changes)
- **Database Delta:** `None` (pure client-side UI navigation indicator; no schema, query, or Redis changes)
- **Design System Delta:** `Not applicable` (`workflow.design.enabled: false`; reuses existing Tailwind CSS v4 theme tokens in `apps/web/src/app/globals.css`, specifically `--primary` across Light & Dark modes, and respects `prefers-reduced-motion: reduce`)
- **Chosen Package & Affected Modules:**
  - Dependency: `@bprogress/next` installed in `apps/web/package.json` (Next.js App Router + React 19 compatible, native indeterminate mode, built-in `delay`, `disableStyle`, and App Router `useRouter` hook)
  - `apps/web/src/components/layout/navigation-progress-provider.tsx` (new `'use client'` wrapper configuring `@bprogress/next/app` `ProgressProvider`, `100ms` show delay, `12s` safety auto-dismiss timeout, same-pathname query-only exclusion, and accessible indeterminate markup)
  - `apps/web/src/app/layout.tsx` (mount `NavigationProgressProvider` globally across all routes while preserving static/ISR rendering for public SEO routes `/u/[username]` and `/posts/[id]`)
  - `apps/web/src/app/globals.css` (custom `3px` true indeterminate sliding bar CSS animation using `var(--primary)`, `z-index: 60`, `pointer-events: none`, and `@media (prefers-reduced-motion: reduce)` static subtle primary bar fallback)
  - Cross-page programmatic navigation call sites (`router.push` / `router.replace`) updated to trigger progress cleanly via `@bprogress/next/app` `useRouter`, while in-page query-only updates (`/search?q=...&tab=...` in `search-page-client.tsx` and `/messages?c=...` conversation switches) remain excluded
  - `apps/web/src/lib/security-headers.ts` (no CSP relaxation required; zero external scripts or CDN styles)

## 2. Verbatim Raw Request
> `Lagyan mo nga ito nung parang indeterminate progress bar loader dun sa top, kasi alam ko supported to sa next JS ung parang habang nag wawait ka na ma compile ung next page may parang progress loader bar dun sa top, gusto ko iimplement mo ito dito`

## 3. Sanitized Scope & Functional Requirements
### In Scope
- Install and integrate **`@bprogress/next`** in `apps/web` wrapped in a dedicated `'use client'` `NavigationProgressProvider` mounted globally in `apps/web/src/app/layout.tsx` across all routes (`AppShell`, `/auth/*`, public `/u/[username]`, `/posts/[id]`, `/stories/[id]`).
- Render a **true indeterminate sliding progress bar** (`3px` height, continuous Material/Facebook-style sweeping highlight using SocialBook's `var(--primary)` blue token across Light and Dark modes, **no corner spinner**), pinned fixed at the top edge (`top: 0`, `inset-x: 0`, `z-index: 60`, `pointer-events: none`) above `z-40` sticky headers and `z-50` modals/Story Viewer with zero layout shift.
- Trigger the top progress bar on:
  - Internal `<Link>` / same-origin anchor clicks that change the pathname
  - Cross-page programmatic `router.push` / `router.replace` navigations (auth redirects, header search submission, notification click navigation, Contacts/Profile message jumps, post author navigation, sign-out / post-delete redirect)
  - Browser Back / Forward (`popstate`) navigations that change the pathname
- **Exclude** non-navigation interactions and in-page query-only updates:
  - Same-pathname query-string-only changes (e.g., `/search?q=...&tab=...` filter/tab updates, `/messages?c=...` conversation switching)
  - External URLs, `target="_blank"`, `download`, `mailto:`/`tel:`, same-page `#hash` anchor jumps, modifier-key clicks (`Ctrl`/`Meta`/`Shift`/`Alt`), `event.defaultPrevented`, and clicks targeting the already-active URL
- **Timing, Safeguards & Accessibility:**
  - `100ms` show delay (`delay={100}`) so instant/cached route transitions do not flicker.
  - `12s` safety auto-dismiss timeout so an aborted, prevented, or stalled navigation never leaves the top bar stuck indefinitely, with proper timer/listener cleanup on unmount.
  - Accessible `role="progressbar"` with `aria-label="Page loading"` (no fake `aria-valuenow` since it is indeterminate) and hidden/removed when idle.
  - `@media (prefers-reduced-motion: reduce)` displays a subtle static `var(--primary)` bar instead of sweeping animation.
- Automated Vitest + React Testing Library unit/component tests and Playwright E2E verification across desktop and mobile viewports.

### Out of Scope
- Replacing or redesigning existing route-level skeletons, inline spinners, or button loading states.
- Tracking background API `fetch()` calls, Socket.IO realtime events, or Cloudinary image upload progress.
- Modifying database schemas, API routes, CSP external origins, or `apps/realtime`.

### Requirements (Functional, Data & UI)
1. **Visual & Theme Specification:** Render a `3px`-tall fixed top bar (`top: 0; left: 0; right: 0; z-index: 60; pointer-events: none`) styled via `apps/web/src/app/globals.css` (`disableStyle` on `ProgressProvider` so all styles are deterministic and CSP-clean) using `var(--primary)` for the indeterminate sliding bars and a subtle tinted track (`color-mix(in oklch, var(--primary) 18%, transparent)`), with **no spinner**.
2. **True Indeterminate Animation & Reduced Motion:** Configure `@bprogress/next` indeterminate mode (`indeterminate: true`, `showSpinner: false`) with smooth GPU-composited (`transform`) continuous sweeping keyframes in `globals.css`. Under `@media (prefers-reduced-motion: reduce)`, disable sweep animations and show a subtle static primary bar while active.
3. **Trigger & Same-Pathname Exclusion Rules:**
   - Trigger on internal `<Link>` clicks, cross-page programmatic `router.push`/`router.replace` navigations (using `@bprogress/next/app` `useRouter`), and browser Back/Forward (`popstate`) when the target pathname differs from the current pathname.
   - Ignore external origins, `target="_blank"`, `download`, `#hash` anchors, modifier clicks, prevented events, already-active URLs, and **same-pathname query-string-only updates** (such as `/search` filter/tab `router.replace` and `/messages?c=...` switches).
4. **Show Delay & Safety Auto-Dismiss:** Apply `delay={100}` so transitions completing under `100ms` do not flash. Track active progress sessions with a `12,000ms` (`12s`) safety timer that calls `stop()` if navigation never settles, clearing the timer immediately upon route completion or unmount.
5. **SSR / Static-ISR / React 19 / ESLint Compliance:** Mount `NavigationProgressProvider` inside `apps/web/src/app/layout.tsx` without introducing `cookies()`/`headers()` calls in `RootLayout`, ensuring public SEO routes (`/u/[username]`, `/posts/[id]`) build cleanly (`pnpm build`) with zero `<Suspense>` / `useSearchParams()` errors, zero hydration mismatches, and zero ESLint (`react-hooks/set-state-in-effect`) warnings.

## 4. Concise Implementation Plan & Tasks
- [x] Task 1 — Add `@bprogress/next` to `apps/web/package.json` (`pnpm --filter @repo/web add @bprogress/next`) and verify TypeScript/React 19/Next.js 16 compatibility.
- [x] Task 2 — Add true indeterminate top progress bar CSS (3px height, `z-index: 60`, `pointer-events: none`, `var(--primary)` theme colors, GPU-composited sweep keyframes, and `prefers-reduced-motion: reduce` static fallback) in `apps/web/src/app/globals.css`.
- [x] Task 3 — Create `apps/web/src/components/layout/navigation-progress-provider.tsx` (`'use client'`) wrapping `@bprogress/next/app` `ProgressProvider` with `disableStyle`, `delay={100}`, `indeterminate: true`, `showSpinner: false`, accessible `role="progressbar"` template, same-pathname query-only exclusion, `popstate` handling, and a `12s` safety auto-dismiss timeout; mount it globally in `apps/web/src/app/layout.tsx`.
- [x] Task 4 — Wire cross-page programmatic `router.push` / `router.replace` call sites (`app-shell.tsx`, `sign-in-form.tsx`, `sign-up-form.tsx`, `sign-out-button.tsx`, `contacts-widget.tsx`, `notifications-panel.tsx`, `post-card.tsx`, `profile-actions.tsx`, `delete-account-section.tsx`, `story-viewer.tsx`) to `@bprogress/next/app` `useRouter` while keeping in-page query-only updates (`/search` filters in `search-page-client.tsx`, `/messages?c=...` switches) excluded.
- [x] Task 5 — Add Vitest + React Testing Library unit/component tests for `NavigationProgressProvider` (trigger vs same-pathname/external/modifier/hash exclusions, `100ms` delay, `12s` safety auto-dismiss, completion/cleanup, accessible role) and Playwright E2E tests covering desktop & mobile viewports, Light/Dark mode, and delayed navigation visibility/dismissal.

## 5. Acceptance Criteria
- [ ] Navigating between internal routes via `<Link>`, cross-page `router.push`/`router.replace`, or browser Back/Forward displays a `3px` true indeterminate sliding progress bar (`var(--primary)`, no spinner, `z-[60]`) after `100ms` while the next route compiles/loads, and dismisses cleanly once the destination route renders.
- [ ] Same-pathname query-string-only updates (e.g., `/search?q=...&tab=...` filter/tab updates, `/messages?c=...` conversation switches) and non-navigation clicks (external links, `target="_blank"`, `download`, `#hash` anchors, modifier-key clicks, prevented events, or active URL) do NOT trigger the progress bar.
- [ ] If a navigation stalls or aborts without completing, the `12s` safety timeout automatically dismisses the bar without leaking timers or listeners.
- [ ] The top progress bar renders cleanly across all routes (`AppShell`, `/auth/*`, `/u/[username]`, `/posts/[id]`, `/stories/[id]`) in Light and Dark modes on desktop and mobile viewports with zero layout shift, `prefers-reduced-motion: reduce` fallback, zero hydration warnings, and strict CSP/static-ISR build compliance.
- [ ] Automated Vitest + Testing Library unit tests and Playwright E2E tests pass, alongside `pnpm lint`, `pnpm typecheck`, and `pnpm build`.

## 6. Open Questions & Ambiguities
None — all ambiguities resolved.
