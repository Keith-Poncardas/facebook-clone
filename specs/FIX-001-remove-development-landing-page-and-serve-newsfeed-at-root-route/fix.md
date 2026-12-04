---
artifact: fix
status: approved
version: 2
updated_at: '2026-12-04T07:22:20Z'
upstream_hashes:
  project_context: b8eb80d24a2d0115778b3b89dbe84512b772f3c8b07b5a872a3f648f02fc75f0
  database: 71d1dc0cc39c52a5f8087f0a06061e38dc6cf26b294f8eef58c5489da05b1d32
---

# Bug Fix: FIX-001 — Remove Development Landing Page and Serve Newsfeed at Root Route

## 1. Traceability & Context Links
- **Fix ID:** `FIX-001`
- **Related Spec / Feature:** `P1-S1` (initial landing page), `P2-S1` (authentication & session guards), `P2-S2` (responsive shell navigation), `P3-S3` (newsfeed page), `P6-S1` (SEO metadata, `robots.txt`, `sitemap.xml`), `FEAT-002` (story viewer/state back links)
- **Affected Invariants:**
  - `docs/context/project-context.md` §3 (Target Users & Roles — unauthenticated visitors must never see newsfeed), §4.1 (Authentication & Onboarding), §4.2 (Newsfeed), §4.12 (SEO Optimization — `robots.txt`, `sitemap.xml`, `noindex, nofollow` on authenticated-only routes)
  - `.agentic/memory/lessons-learned.md` (keep `prefetch={false}` on authenticated dynamic routes to prevent stale Next.js 16 RSC client router cache)

## 2. Verbatim Raw Bug Report
> Based on the attached screenshot, I want you to remove this specific landing page entirely. It was only necessary during the development phase, so we no longer need it.
>
> Currently, even when a user is already logged in, navigating to either of these URLs:
>
> - `http://localhost:3000/`
> - `https://socialbook-web-ten.vercel.app/`
>
> redirects them to the landing page instead of taking them directly to the application.
>
> **What I want:**
>
> 1. Make the root route (`/`) the actual main entry point of the application.
> 2. Remove the need to explicitly navigate to `/feed` to access the news feed.
> 3. When an authenticated user visits `/`, display the news feed directly.
> 4. When an unauthenticated user visits `/`, redirect them to the login page.
> 5. Remove the existing landing page and its associated routing logic since it is no longer needed.
>
> **Important:** I want the routing behavior to follow Facebook's approach as closely as possible. The root URL (`/`) should be the primary entry point to the application, not a separate marketing or landing page.
>
> Ensure that all existing authentication guards, protected routes, and navigation flows continue to work correctly after this change. Also, update any affected internal links and redirects so the application consistently uses `/` as the news feed route.

## 3. Symptom & Reproduction
- **Observed Behavior:**
  - Navigating to `/` (`http://localhost:3000/` or `https://socialbook-web-ten.vercel.app/`) always renders the static development landing card ("SOCIAL PLATFORM / SocialBook" with "Sign In", "Create Account", and "Check API Health" buttons), even when the user already holds an active Better Auth session.
  - The actual Newsfeed is mounted separately at `/feed`, and all authentication redirects, callback fallbacks, navigation links, brand logos, and story return links target `/feed`.
- **Expected Behavior:**
  - `/` is the primary authenticated Newsfeed entry point (Facebook-style routing).
  - Authenticated users visiting `/` immediately see the Newsfeed inside `AppShell` without needing to navigate to `/feed`.
  - Unauthenticated users visiting `/` are immediately redirected server-side to `/auth/sign-in` (never rendering the old development landing page or leaking Newsfeed data).
  - The obsolete development landing page UI and its metadata/routing logic are removed, and all internal auth redirects, default callback URLs, navigation items, brand links, and story back-links consistently point to `/`.
- **Reproduction Steps:**
  1. Sign in to SocialBook via `/auth/sign-in` (or visit `/` while unauthenticated).
  2. Navigate directly to `http://localhost:3000/` (or `https://socialbook-web-ten.vercel.app/`).
  3. Observe the static development landing page with "Sign In", "Create Account", and "Check API Health" instead of the Newsfeed (when authenticated) or redirect to `/auth/sign-in` (when unauthenticated).

## 4. Root Cause Analysis
- **Location:**
  - `apps/web/src/app/page.tsx` (`HomePage`, `metadata = buildHomeMetadata()`)
  - `apps/web/src/app/feed/page.tsx` (`FeedPage`, `requirePageSession('/feed')`)
  - `apps/web/src/lib/auth-guards.ts` (`sanitizeCallbackUrl` default `fallback = '/feed'`, `requirePageSession` default `callbackUrl = '/feed'`)
  - `apps/web/src/app/auth/sign-in/page.tsx` (`SignInPage` calling `sanitizeCallbackUrl(rawCallback, '/feed')`)
  - `apps/web/src/app/auth/sign-up/page.tsx` (`SignUpPage` calling `redirect('/feed')`)
  - `apps/web/src/components/auth/sign-in-form.tsx` (`SignInForm` default `callbackUrl = '/feed'`)
  - `apps/web/src/components/auth/sign-up-form.tsx` (`SignUpForm` `callbackURL: '/feed'` and `router.push('/feed')`)
  - `apps/web/src/components/layout/nav-items.ts` (`PRIMARY_NAV_ITEMS` entry `{ id: 'feed', label: 'Feed', href: '/feed', prefetch: false }`, `isNavItemActive`)
  - `apps/web/src/components/layout/app-shell.tsx` (desktop brand `<Link href="/feed">` at line 445 and mobile brand `<Link href="/feed">` at line 588)
  - `apps/web/src/components/layout/public-header.tsx` (brand `<Link href="/">` at line 14 without `prefetch={false}`)
  - `apps/web/src/components/stories/story-deep-link-view.tsx` (`handleClose` calling `router.push('/feed')` at line 27)
  - `apps/web/src/components/stories/story-state-card.tsx` (`StoryStateCard` default `backHref = '/feed'` at line 16)
  - `apps/web/src/lib/seo.ts` (`buildHomeMetadata()` marking `/` as `INDEX_FOLLOW_ROBOTS`; `ROBOTS_DISALLOW_PATHS` listing `/feed`)
  - `apps/web/src/lib/sitemap.ts` (`buildSitemapEntries()` including `/` as priority `1` and degrading to `[ '/' ]` on error)
- **Why It Happens:**
  - During `P1-S1` foundation scaffolding, `apps/web/src/app/page.tsx` was created as a static, unauthenticated development landing page (linking to `/auth/sign-in`, `/auth/sign-up`, and `/api/health`) and never replaced once the Newsfeed was implemented at `apps/web/src/app/feed/page.tsx` in `P3-S3`.
  - Consequently, `/` performs no session check (`getServerSession` / `requirePageSession`), renders the static placeholder card unconditionally for both authenticated and unauthenticated visitors, and all application navigation/auth flows hardcode `/feed` as the home destination.

## 5. Surgical Fix Plan & Scope Boundaries
### In Scope (Files & Changes)
- `apps/web/src/app/page.tsx`:
  - Remove the static development landing page ("SOCIAL PLATFORM / SocialBook", Sign In / Create Account / Check API Health buttons) and `buildHomeMetadata()`.
  - Replace it with the dynamic (`export const dynamic = 'force-dynamic'`) Newsfeed Server Component moved from `apps/web/src/app/feed/page.tsx`, exporting `metadata` with `{ title: 'Newsfeed', robots: NOINDEX_ROBOTS, openGraph: null, twitter: null }`, and guarding access with `await requirePageSession('/')`.
- `apps/web/src/app/feed/page.tsx`:
  - Replace the Newsfeed implementation with a permanent redirect (`permanentRedirect('/')`, HTTP `308`) and `export const metadata: Metadata = { title: 'Newsfeed', robots: NOINDEX_ROBOTS, openGraph: null, twitter: null }` so legacy bookmarks or cached links seamlessly route to `/` (which renders Newsfeed if signed in or redirects to `/auth/sign-in` if signed out).
- `apps/web/src/lib/auth-guards.ts`:
  - Update default `fallback` in `sanitizeCallbackUrl` and default `callbackUrl` in `requirePageSession` from `'/feed'` to `'/'`.
  - In `requirePageSession`, when `safeCallback === '/'`, redirect cleanly to `'/auth/sign-in'` (omitting the redundant `?callbackUrl=%2F` query parameter since `'/'` is already the default post-login destination). For all other protected routes (e.g., `/friends`, `/messages`, `/notifications`, `/settings`, `/search`, `/stories/[id]`), continue redirecting to `/auth/sign-in?callbackUrl=${encodeURIComponent(safeCallback)}`.
- `apps/web/src/app/auth/sign-in/page.tsx` & `apps/web/src/app/auth/sign-up/page.tsx`:
  - Update default `sanitizeCallbackUrl(rawCallback, '/')` and authenticated `redirect('/')` destinations from `'/feed'` to `'/'`.
- `apps/web/src/components/auth/sign-in-form.tsx` & `apps/web/src/components/auth/sign-up-form.tsx`:
  - Update default `callbackUrl = '/'`, Better Auth `callbackURL: '/'`, and post-signup `router.push('/')` from `'/feed'` to `'/'`.
- `apps/web/src/components/layout/nav-items.ts`:
  - Change the `feed` item in `PRIMARY_NAV_ITEMS` from `href: '/feed'` to `href: '/'` (preserving `prefetch: false`).
  - Explicitly handle root matching in `isNavItemActive`: `if (href === '/') return pathname === '/';` so `/` is active strictly on `/` and never falsely highlights on sub-routes like `/friends` or `/messages`.
- `apps/web/src/components/layout/app-shell.tsx`:
  - Update desktop navbar logo `<Link href="/feed">` (line 445) and mobile topbar logo `<Link href="/feed">` (line 588) to `href="/"` (preserving `prefetch={false}`).
- `apps/web/src/components/layout/public-header.tsx`:
  - Keep the brand logo pointing to `href="/"` and add `prefetch={false}` so Next.js does not eagerly prefetch the dynamic root redirect on unauthenticated pages (`/auth/*`, `/u/[username]`, `/posts/[id]`).
- `apps/web/src/components/stories/story-deep-link-view.tsx` & `apps/web/src/components/stories/story-state-card.tsx`:
  - Update `router.push('/feed')` and default `backHref = '/feed'` to `'/'`.
- `apps/web/src/lib/seo.ts` & `apps/web/src/lib/sitemap.ts`:
  - Remove the now-unused `buildHomeMetadata()` helper from `apps/web/src/lib/seo.ts`.
  - Keep `Allow: /` and existing `ROBOTS_DISALLOW_PATHS` (including `'/feed'`) in `apps/web/src/lib/seo.ts` so crawlers can still index `/u/*` and `/posts/*` while blocking private/auth/legacy paths.
  - Remove the root `'/'` entry from `buildSitemapEntries()` in `apps/web/src/lib/sitemap.ts` (including its error fallback, returning `[]` on DB error) so `/sitemap.xml` strictly indexes public `/u/[username]` profiles and `PUBLIC` `/posts/[id]` pages.
- `docs/context/project-context.md` §4.12 (Surgical Upstream Doc Sync):
  - Clarify that `/` is the authenticated-only Newsfeed entry point (`noindex, nofollow`, redirecting unauthenticated visitors to `/auth/sign-in`), `sitemap.xml` lists only public profiles and `PUBLIC` posts, and `robots.txt` keeps `Allow: /` for public profile/post discovery while blocking private/auth/legacy routes (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/stories`, `/api`, `/auth`).
- Unit, component, integration, and E2E tests referencing `/` as landing page or `/feed` as the post-auth Newsfeed route:
  - Unit/component/integration tests: `apps/web/src/__tests__/home-page.test.tsx` (rewrite to test authenticated Newsfeed / unauthenticated redirect on `/`), `apps/web/src/__tests__/app-shell.test.tsx`, `apps/web/src/__tests__/auth-forms.test.tsx`, `apps/web/src/__tests__/auth-guards.test.ts`, `apps/web/src/__tests__/theme.test.ts`, `apps/web/src/__tests__/seo.test.ts`, `apps/web/src/__tests__/seo.integration.test.ts`, `apps/web/src/components/stories/__tests__/stories-ui.test.tsx`.
  - E2E tests: `apps/web/e2e/smoke.spec.ts`, `apps/web/e2e/auth.spec.ts`, `apps/web/e2e/seo.spec.ts`, `apps/web/e2e/shell-theme.spec.ts`, `apps/web/e2e/posts.spec.ts`, `apps/web/e2e/newsfeed-likes-shares.spec.ts`, `apps/web/e2e/comments.spec.ts`, `apps/web/e2e/friends-following.spec.ts`, `apps/web/e2e/messaging.spec.ts`, `apps/web/e2e/notifications.spec.ts`, `apps/web/e2e/profile-settings.spec.ts`, `apps/web/e2e/search-discovery.spec.ts`, `apps/web/e2e/security-hardening.spec.ts`, `apps/web/e2e/stories.spec.ts`.

### Out of Scope
- Do **not** alter API routes (`GET /api/feed`, `GET /api/stories/feed`, `GET /api/health`, `/api/auth/*`) — backend endpoints remain unchanged.
- Do **not** modify database schema, migrations, Redis keys, or `apps/realtime`.
- Do **not** redesign the Newsfeed UI, `SignInForm`, `SignUpForm`, or `AppShell` visual styling beyond updating links/routing.
- Do **not** weaken any security headers, CSRF checks, auth guards, or public `/u/[username]` & `/posts/[id]` SSR/SEO behavior.

## 6. Regression Test Plan & Verification Criteria
- [ ] Unauthenticated `GET /` redirects cleanly to `/auth/sign-in` (no `?callbackUrl=%2F`), leaks zero Newsfeed HTML/data, and preserves baseline security headers
- [ ] Authenticated `GET /` renders the Newsfeed directly inside `AppShell` with `Feed` marked `aria-current="page"` and `noindex, nofollow` metadata (and never renders the old development landing page)
- [ ] Legacy `GET /feed` issues a `308` permanent redirect to `/` (rendering Newsfeed for authenticated users and redirecting unauthenticated visitors to `/auth/sign-in`)
- [ ] Signing in (email/password & OAuth callback default) and signing up land on `/`, and visiting `/auth/sign-in` or `/auth/sign-up` while already authenticated redirects to `/`
- [ ] Signing in with an explicit relative `callbackUrl` (e.g., `/messages`, `/posts/[id]`) still redirects back to that target route; open-redirect inputs fall back safely to `/`
- [ ] Brand logo links (`AppShell` desktop/mobile and `PublicHeader` with `prefetch={false}`), Feed nav item (`isNavItemActive` active strictly on `/`, never on `/friends` or `/messages`), and Story close/back links all target `/`
- [ ] Public profiles (`/u/[username]`), `PUBLIC` post pages (`/posts/[id]`), `/robots.txt` (`Allow: /` + private/legacy disallows), and `/sitemap.xml` (no `/` entry; only public profiles and `PUBLIC` posts) pass all SEO & privacy checks
- [ ] Full automated verification suite passes (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, and Playwright E2E suite)

## 7. Open Questions & Ambiguities
None — all ambiguities resolved.
