# Implementation Plan: P6-S1 — Dynamic SEO Metadata, Open Graph, Canonical URLs, Sitemap & Robots

## 1. Technical Approach

### Architecture & Module Boundaries
- **Pure SEO & Metadata Factory (`apps/web/src/lib/seo.ts`):**
  - Centralizes canonical URL normalization, metadata construction, and robots configuration into pure, deterministic functions free of DB/Redis dependencies so every metadata rule can be unit-tested exhaustively without Next.js runtime scaffolding.
  - `resolveSiteUrl(rawUrl?)` reads `NEXT_PUBLIC_APP_URL` (or an explicit override in tests), parses it with `new URL(...)`, verifies `http:` / `https:` protocol, and returns `parsed.origin` (eliminating trailing slashes and accidental double-slash joins). Falls back cleanly to `http://localhost:3000` when unset/invalid in isolated non-production or unit-test environments.
  - `buildCanonicalUrl(pathname, siteUrl?)` normalizes leading slashes and explicitly strips any query string or hash fragment (so `/posts/<id>?comment=<uuid>` and `/u/Alice?tab=posts` always resolve cleanly to canonical path-only URLs).
  - `sanitizeMetadataImageUrl(rawUrl)` validates `http:` / `https:` URLs before placing any Cloudinary or Google avatar URL into `openGraph.images` or `twitter.images`.
  - `truncateMetaDescription(text, maxLength = 160)` collapses whitespace/newlines and truncates cleanly with `...`.
  - `buildProfileMetadata(profile: PublicUserProfile | null, siteUrl?)`:
    - Only accepts `PublicUserProfile` (sourced from `PUBLIC_USER_COLUMNS`, structurally incapable of carrying `email` or `accounts` metadata).
    - Emits `openGraph: { type: 'profile', url, siteName, title, description, username, images? }`, `twitter`, `alternates: { canonical: '/u/${profile.username}' }`, and `robots: INDEX_FOLLOW_ROBOTS`.
    - When `profile === null`, emits `{ title: 'Profile Not Found', robots: NOINDEX_ROBOTS }` with zero OG/Twitter/canonical tags.
  - `buildPostMetadata(post: PostDto | null, siteUrl?)`:
    - When `!post`: returns `{ title: 'Post Not Found', robots: NOINDEX_ROBOTS }`.
    - When `post.visibility !== 'PUBLIC'` (`FRIENDS` or `ONLY_ME` viewed by an authorized authenticated user): returns `{ title: 'Private Post', robots: NOINDEX_ROBOTS }`—explicitly omitting `description`, `openGraph`, `twitter`, and `alternates.canonical` so private content and media URLs never appear in HTML meta tags or link-unfurler caches.
    - When `post.visibility === 'PUBLIC'`:
      - Uses `title: { absolute: \`\${post.author.name} (@\${post.author.username}) on \${APP_NAME}\` }` so Next.js does not append a redundant `| SocialBook` suffix.
      - Uses `buildPostMetaDescription(post)` from `@/lib/post-types`.
      - Sets `alternates: { canonical: \`/posts/\${post.id}\` }` (ignoring `?comment=` query parameters).
      - Resolves up to 4 social-card images: first `post.media` (`POST_IMAGE` attachments), else `post.sharedPost.post.media` when `post.isShare && post.sharedPost?.status === 'AVAILABLE'`, else `post.author.image` as a single avatar fallback for Open Graph. Sets `twitter.card` to `'summary_large_image'` when post/shared media photos exist and `'summary'` otherwise.
      - Emits `openGraph: { type: 'article', url, siteName, title, description, publishedTime: post.createdAt, modifiedTime: post.editedAt ?? post.updatedAt, authors: [buildCanonicalUrl(\`/u/\${post.author.username}\`, siteUrl)], images? }`, `twitter`, and `robots: INDEX_FOLLOW_ROBOTS`.
  - `buildRobotsConfig(siteUrl?)` returns the `MetadataRoute.Robots` structure allowing `/`, disallowing `['/feed', '/friends', '/messages', '/notifications', '/search', '/settings', '/api', '/auth']`, and advertising `sitemap: buildCanonicalUrl('/sitemap.xml', siteUrl)`.

- **Indexed Sitemap Service (`apps/web/src/lib/sitemap.ts`) & App Router Metadata Routes (`apps/web/src/app/robots.ts`, `apps/web/src/app/sitemap.ts`):**
  - `buildSitemapEntries(deps?)` accepts injectable `{ db, siteUrl, maxUsers, maxPosts, logger }` and runs two concurrent narrow projections via `Promise.all`:
    1. `db.select({ username: users.username, updatedAt: users.updatedAt }).from(users).orderBy(desc(users.updatedAt)).limit(maxUsers)` → backed by `users_updated_at_idx`.
    2. `db.select({ id: posts.id, updatedAt: posts.updatedAt }).from(posts).where(eq(posts.visibility, 'PUBLIC')).orderBy(desc(posts.updatedAt)).limit(maxPosts)` → backed by partial index `posts_public_updated_at_idx`.
  - Default caps: `SITEMAP_MAX_USERS = 10_000` and `SITEMAP_MAX_PUBLIC_POSTS = 10_000` (at most `20,001` URLs including `/`, safely under the 50,000-URL sitemap protocol limit).
  - Computes the homepage `lastModified` as the newest `updatedAt` across queried profiles/posts (or current timestamp when DB is empty), emits `/`, then `/u/<username>`, then `/posts/<id>`.
  - On unexpected DB error, logs a sanitized warning via `createLogger('sitemap')` and degrades gracefully to returning the homepage entry so `/sitemap.xml` remains valid XML without leaking internal stack traces or SQL details.
  - Both `apps/web/src/app/robots.ts` and `apps/web/src/app/sitemap.ts` declare `export const dynamic = 'force-dynamic'` so `pnpm build` never requires live PostgreSQL access at build time and runtime changes (new users, new public posts, visibility flips, deleted accounts) propagate immediately.

- **Semantic HTML & Route Metadata Hygiene:**
  - `apps/web/src/app/layout.tsx` exports `metadata = buildRootMetadata()`.
  - `apps/web/src/app/page.tsx` exports `metadata = buildHomeMetadata()`.
  - `apps/web/src/app/u/[username]/page.tsx` and `apps/web/src/app/posts/[id]/page.tsx` delegate `generateMetadata` to `buildProfileMetadata` / `buildPostMetadata`.
  - All 8 private/auth routes (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/auth/sign-in`, `/auth/sign-up`) consistently reference `NOINDEX_ROBOTS`.
  - Minor semantic HTML polish on public views without altering visual layout or existing design tokens:
    - `apps/web/src/components/layout/public-header.tsx`: wrap header brand link in `<nav aria-label="Primary">` for clean landmark structure.
    - `apps/web/src/components/posts/post-detail-view.tsx`: add `<h1 className="sr-only">Post by {post.author.name} (@{post.author.username})</h1>` so `/posts/[id]` has a single `<h1>` above the `<article>` and comments `<h2>`.
    - `apps/web/src/components/posts/profile-timeline.tsx`: add `<h2 className="sr-only">Posts</h2>` inside `<section aria-label="Profile posts">` and wrap each rendered `PostCard` in `<article aria-label={`Post by ${post.author.name}`}>`.

### Backward Compatibility & Security
- Reuses existing `getPublicProfileByUsername` (Redis-cached `PUBLIC_USER_COLUMNS`), `getPostByIdForViewer`, and `buildPostMetaDescription` without modifying any API payloads or DB contracts.
- Preserves existing static CSP and security headers in `apps/web/src/lib/security-headers.ts` (`next.config.ts`).
- Zero new environment variables required (`NEXT_PUBLIC_APP_URL` is already validated in `apps/web/src/lib/env.ts`).

## 2. Planned File Changes

### Create
- `apps/web/src/lib/seo.ts` — Pure SEO configuration, canonical URL builder, root/home/profile/post metadata builders, and `robots.txt` builder.
- `apps/web/src/lib/sitemap.ts` — Indexed PostgreSQL sitemap entry loader (`buildSitemapEntries`) with dependency injection, caps, and safe error degradation.
- `apps/web/src/app/robots.ts` — Dynamic Next.js App Router `/robots.txt` metadata route (`export const dynamic = 'force-dynamic'`).
- `apps/web/src/app/sitemap.ts` — Dynamic Next.js App Router `/sitemap.xml` metadata route (`export const dynamic = 'force-dynamic'`).
- `apps/web/src/__tests__/seo.test.ts` — Vitest unit tests covering all `seo.ts`, `robots.ts`, and `sitemap.ts` helpers, edge cases, canonicalization, OG/Twitter tags, and privacy boundaries.
- `apps/web/src/__tests__/seo.integration.test.ts` — Live PostgreSQL integration test (`TEST_DATABASE_URL`) verifying `buildSitemapEntries` includes public profiles & `PUBLIC` posts only, strictly excludes `FRIENDS`/`ONLY_ME` posts, and reacts immediately when a post's visibility changes from `PUBLIC` to `FRIENDS`/`ONLY_ME`.
- `apps/web/e2e/seo.spec.ts` — Playwright E2E crawler & privacy-boundary test suite verifying `/robots.txt`, `/sitemap.xml`, SSR metadata/OG/Twitter/canonical/robots tags, `?comment=` canonical stripping, semantic landmarks, `404` + `noindex` on non-public posts & missing profiles, `noindex` on auth pages, redirect protection on private pages, and zero email leakage in unauthenticated HTML.

### Modify
- `apps/web/src/app/layout.tsx` — Switch root `metadata` export to `buildRootMetadata()` (adding `metadataBase`, `applicationName`, default `openGraph`, and `twitter`).
- `apps/web/src/app/page.tsx` — Export `metadata = buildHomeMetadata()` with canonical `/`, Open Graph, Twitter, and `index, follow`.
- `apps/web/src/app/u/[username]/page.tsx` — Wire `generateMetadata` to `buildProfileMetadata(profile)`.
- `apps/web/src/app/posts/[id]/page.tsx` — Wire `generateMetadata` to `buildPostMetadata(post)`.
- `apps/web/src/app/feed/page.tsx`, `apps/web/src/app/friends/page.tsx`, `apps/web/src/app/messages/page.tsx`, `apps/web/src/app/notifications/page.tsx`, `apps/web/src/app/search/page.tsx`, `apps/web/src/app/settings/page.tsx`, `apps/web/src/app/auth/sign-in/page.tsx`, `apps/web/src/app/auth/sign-up/page.tsx` — Standardize `robots: NOINDEX_ROBOTS` import from `@/lib/seo`.
- `apps/web/src/components/layout/public-header.tsx` — Add `<nav aria-label="Primary">` semantic landmark around brand navigation.
- `apps/web/src/components/posts/post-detail-view.tsx` — Add accessible `<h1 className="sr-only">` heading above the `<article>` landmark on `/posts/[id]`.
- `apps/web/src/components/posts/profile-timeline.tsx` — Add `<h2 className="sr-only">Posts</h2>` and `<article>` wrappers around timeline `PostCard` items.

## 3. Data & Migration Plan
- **None.** All required tables (`users`, `posts`) and indexes (`users_updated_at_idx`, `posts_public_updated_at_idx`, `users_username_unique`) are already deployed from `P1-S2`. No Drizzle schema changes or SQL migrations are needed.

## 4. Verification & Test Strategy

| Acceptance Criterion | Automated Test Mapping |
|---|---|
| **AC-1** (Root & homepage metadata, `metadataBase`, canonical `/`) | `seo.test.ts` (`resolveSiteUrl`, `buildCanonicalUrl`, `buildRootMetadata`, `buildHomeMetadata`); `e2e/seo.spec.ts` (unauthenticated `GET /` SSR HTML `<title>`, `description`, `og:*`, `twitter:*`, `link[rel="canonical"]`, `robots`) |
| **AC-2** (Public profile SSR metadata, OG `profile`, lowercase canonical, semantic landmarks, 404 + `noindex`, zero email leak) | `seo.test.ts` (`buildProfileMetadata` with/without bio & avatar, mixed-case canonicalization, null 404); `e2e/seo.spec.ts` (unauthenticated `GET /u/<username>` + mixed-case `/u/<UPPER>` + nonexistent `/u/nonexistent` + email-absence assertion + `<header>/<main>/<h1>/<section>/<article>` check) |
| **AC-3** (Public post SSR metadata, OG `article`, up to 4 photo `og:image`, Twitter card type, `?comment=` canonical stripping, semantic landmarks) | `seo.test.ts` (`buildPostMetadata` for text-only, 1–4 photos, shared post with available/unavailable target, non-HTTP image filtering, no double `"SocialBook"` suffix); `e2e/seo.spec.ts` (unauthenticated `GET /posts/<id>?comment=<uuid>` checking `<link rel="canonical">` strips query string, `og:type="article"`, `article:published_time`, `<h1>`/`<article>`/`<time>`) |
| **AC-4** (Private post `404`/`noindex` & zero OG leakage + all private/auth routes `noindex, nofollow`) | `seo.test.ts` (`buildPostMetadata` for `FRIENDS`, `ONLY_ME`, and `null` verifying `noindex, nofollow` and absent `openGraph`/`twitter`/`canonical`; static audit of private/auth page `metadata.robots`); `e2e/seo.spec.ts` (unauthenticated `FRIENDS`/`ONLY_ME` post → `404` + `noindex`; authenticated owner viewing `ONLY_ME` post → `noindex, nofollow` + zero `og:description`; `/auth/sign-in` & `/auth/sign-up` → `noindex, nofollow`; unauthenticated `/feed`, `/messages`, `/notifications`, `/settings` → redirect to `/auth/sign-in`) |
| **AC-5** (Dynamic `/robots.txt`) | `seo.test.ts` (`buildRobotsConfig` & `robots()` route export); `e2e/seo.spec.ts` (`GET /robots.txt` HTTP 200 verifying `User-Agent: *`, `Allow: /`, all 8 `Disallow:` paths, and `Sitemap: .../sitemap.xml`) |
| **AC-6** (Dynamic `/sitemap.xml` backed by indexed DB queries; `PUBLIC` posts only) | `seo.test.ts` (`buildSitemapEntries` with mocked DB including empty DB, cap enforcement, DB-error fallback); `seo.integration.test.ts` (live PostgreSQL seeding users + `PUBLIC`/`FRIENDS`/`ONLY_ME` posts, confirming strict inclusion/exclusion and immediate removal upon visibility change); `e2e/seo.spec.ts` (`GET /sitemap.xml` HTTP 200 XML containing `/`, Alice's `/u/<username>`, Alice's `PUBLIC` `/posts/<id>`, and strictly excluding `FRIENDS`/`ONLY_ME` post IDs and private paths) |
| **AC-7** (Full verification suite green) | `atool verify P6-S1 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`), `pnpm --filter @repo/web test:integration -- src/__tests__/seo.integration.test.ts`, and Playwright E2E `e2e/seo.spec.ts` (desktop + mobile) |
