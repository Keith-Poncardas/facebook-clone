---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-03T03:03:21Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P6-S1 — Dynamic SEO Metadata, Open Graph, Canonical URLs, Sitemap & Robots

## 1. Traceability
- **Roadmap Phase:** `PHASE-6` (*SEO Optimization, Security Hardening & Production Readiness*)
- **Specification ID:** `P6-S1` (`seo-metadata-sitemap-robots`)
- **Depends On:** `P3-S2` (`IMPLEMENTED`), `P2-S4` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 2 & Section 3 (Unauthenticated Visitor / Search Engine Crawler access boundaries: public profiles & `PUBLIC` posts indexable; private user fields, `FRIENDS`/`ONLY_ME` posts, feed, messaging, notifications, and friend requests strictly excluded)
  - `docs/context/project-context.md` Section 4.1 (URL-safe unique usernames at `/u/[username]`; old usernames return `404 Not Found`)
  - `docs/context/project-context.md` Section 4.2 (Per-post visibility: `PUBLIC`, `FRIENDS`, `ONLY_ME`; dedicated `/posts/[id]` detail pages; quote-shares/reposts of `PUBLIC` posts)
  - `docs/context/project-context.md` Section 4.4 (Public profile display fields; private fields like `email` and auth metadata never exposed in HTML or metadata)
  - `docs/context/project-context.md` Section 4.12 (Dynamic `<title>`, meta descriptions, Open Graph metadata, semantic HTML, canonical URLs, dynamic `robots.txt`, dynamic `sitemap.xml`, `noindex, nofollow` on authenticated and non-public routes)
  - `docs/context/project-context.md` Section 7.1 & Section 7.2 (Sanitized errors, indexed DB queries, zero N+1 queries)
  - `docs/database/architecture.md` Section 2.1 (`users` table & `PUBLIC_USER_COLUMNS`), Section 2.2 (`posts` & `media_assets`), Section 3.1 #2 (Public Profile & SEO Pages + `sitemap.xml` query pattern), Section 5.1 (`users_updated_at_idx` and partial index `posts_public_updated_at_idx`)
  - `.agentic/memory/decisions.md` `ADR-003` (Per-post visibility with SEO strictly restricted to public profiles and `PUBLIC` posts), `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P6-S1`)

## 2. Objective & Scope

### Objective
Deliver complete, production-ready search engine optimization and social link-preview metadata for SocialBook's public surfaces (`/`, `/u/[username]`, and `PUBLIC` `/posts/[id]`) while maintaining an airtight privacy boundary around non-public content (`FRIENDS` / `ONLY_ME` posts), private user attributes (`email`, account credentials), and authenticated/auth routes. Configure `metadataBase` and shared Open Graph / Twitter card helpers, enrich dynamic `generateMetadata` on public profiles and `PUBLIC` posts with canonical URLs and rich social cards, audit semantic HTML landmarks on public pages, expose dynamic `/robots.txt` and PostgreSQL-backed `/sitemap.xml` routes using existing indexes, and verify every SEO and privacy-boundary guarantee with automated unit, integration, and Playwright E2E tests.

### In Scope
1. **Shared SEO Configuration & Pure Helpers (`apps/web/src/lib/seo.ts`):**
   - Canonical site URL resolution from `NEXT_PUBLIC_APP_URL` (normalized origin with trailing slash stripped and safe fallback `http://localhost:3000` when unset in isolated test/build contexts).
   - `buildCanonicalUrl(pathname)` producing clean absolute URLs without duplicate slashes or tracking/deep-link query parameters.
   - Pure metadata builders for:
     - Root site defaults (`metadataBase`, `applicationName`, `title` template `%s | SocialBook`, default `description`, default `openGraph`, default `twitter` card).
     - Public homepage (`/`) with canonical URL `/` and explicit `robots: { index: true, follow: true }`.
     - Public user profiles (`/u/[username]`): dynamic `<title>`, sanitized/truncated bio description (or clean fallback), normalized lowercase `alternates.canonical` (`/u/<username>`), `openGraph` (`type: 'profile'`, `url`, `siteName`, `title`, `description`, `username`, avatar `images` when available), `twitter` (`card: 'summary'`, `title`, `description`, optional avatar image), and `robots: { index: true, follow: true }` (or `noindex, nofollow` on 404).
     - Post detail pages (`/posts/[id]`):
       - For `PUBLIC` posts: dynamic `<title>`, truncated `description`, `alternates.canonical` (`/posts/<id>`, explicitly ignoring query parameters such as `?comment=<id>`), `openGraph` (`type: 'article'`, `url`, `siteName`, `title`, `description`, `publishedTime`, `modifiedTime`, `authors`, and up to 4 attached `media` image URLs—falling back to `sharedPost.post.media` when a `PUBLIC` share post has no direct images and embeds an available `PUBLIC` post), `twitter` (`card: 'summary_large_image'` when post/shared media images exist, else `'summary'`), and `robots: { index: true, follow: true }`.
       - For non-public (`FRIENDS` / `ONLY_ME`) posts and missing/unauthorized posts: strictly emit `robots: { index: false, follow: false }`, generic/minimal `<title>`, and omit `description`, `openGraph`, `twitter`, and `alternates.canonical` so private post text, author handles, or media URLs never leak to crawlers or link unfurlers.
     - Standard `NOINDEX_ROBOTS` constant (`{ index: false, follow: false }`) applied consistently across all authenticated, auth, and non-public routes.
2. **Root Layout, Public Pages & Private Route Metadata Audit (`apps/web/src/app/**`):**
   - Update `apps/web/src/app/layout.tsx` to configure `metadataBase`, `applicationName`, default `openGraph`, and default `twitter` metadata.
   - Update `apps/web/src/app/page.tsx` to export homepage `metadata` with `alternates.canonical: '/'`, `openGraph`, and `robots: { index: true, follow: true }`.
   - Upgrade `generateMetadata` in `apps/web/src/app/u/[username]/page.tsx` and `apps/web/src/app/posts/[id]/page.tsx` to use the shared SEO builders.
   - Audit and verify all authenticated & auth pages (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/auth/sign-in`, `/auth/sign-up`) explicitly emit `robots: { index: false, follow: false }` and never emit public Open Graph content.
3. **Semantic HTML & Heading Hierarchy Audit on Public Pages:**
   - Ensure `/`, `/u/[username]`, and `/posts/[id]` expose clean semantic landmarks (`<header>`, `<nav>`, `<main>`, `<section>`, `<article>`, `<time dateTime="...">`) and a valid heading hierarchy (single `<h1>` per page, `<h2>` for secondary sections like profile timeline posts and post comments), including adding an accessible `<h1>` landmark on `/posts/[id]` and wrapping profile timeline items in `<article>`.
4. **Dynamic `/robots.txt` (`apps/web/src/app/robots.ts`):**
   - Next.js App Router `robots()` returning `MetadataRoute.Robots`:
     - `rules`: `userAgent: '*'`, `allow: '/'`, `disallow: ['/feed', '/friends', '/messages', '/notifications', '/search', '/settings', '/api', '/auth']`.
     - `sitemap`: `${siteOrigin}/sitemap.xml`.
5. **Dynamic `/sitemap.xml` (`apps/web/src/app/sitemap.ts` & `apps/web/src/lib/sitemap.ts`):**
   - Next.js App Router `sitemap()` with `export const dynamic = 'force-dynamic'` backed by a pure, testable service helper (`buildSitemapEntries(deps)`) querying PostgreSQL using existing indexes:
     - `users` (`username`, `updatedAt`) ordered by `updated_at DESC` (`users_updated_at_idx`), strictly never selecting `email` or private fields.
     - `posts` (`id`, `updatedAt`) filtered by `WHERE visibility = 'PUBLIC'` ordered by `updated_at DESC` (`posts_public_updated_at_idx`).
   - Enforces a deterministic per-entity upper cap (e.g., `10,000` profiles + `10,000` public posts, safely below the 50,000-URL XML sitemap protocol limit) to bound serverless memory and latency.
   - Always emits the homepage `/` entry plus `/u/<username>` and `/posts/<id>` (`PUBLIC` only), with `lastModified`, `changeFrequency`, and `priority`.
   - Strictly excludes `FRIENDS` posts, `ONLY_ME` posts, auth routes, API routes, and authenticated-only routes.
6. **Automated SEO & Privacy-Boundary Test Coverage:**
   - Vitest unit tests (`apps/web/src/__tests__/seo.test.ts`): URL normalization, root/home/profile/post metadata generation (public vs `FRIENDS` vs `ONLY_ME` vs 404, uppercase username canonicalization, `?comment=` canonical stripping, photo vs text-only vs shared post OG/Twitter images, bio/content truncation & whitespace normalization, zero email/private field leakage), `robots.ts` output, and `sitemap.ts` / `buildSitemapEntries` output (including empty DB and cap enforcement).
   - Live PostgreSQL integration test (`apps/web/src/__tests__/seo.integration.test.ts`): seeds real users plus `PUBLIC`, `FRIENDS`, and `ONLY_ME` posts, runs `buildSitemapEntries` against PostgreSQL, and verifies only public profiles and `PUBLIC` posts appear while `FRIENDS`/`ONLY_ME` posts are strictly absent and no emails are queried/emitted.
   - Playwright E2E test (`apps/web/e2e/seo.spec.ts`): unauthenticated crawler verification of `/robots.txt`, `/sitemap.xml`, SSR HTML `<title>`, `<meta name="description">`, `<meta property="og:*">`, `<meta name="twitter:*">`, `<link rel="canonical">`, `<meta name="robots">`, and semantic HTML landmarks across `/`, `/u/[username]`, `PUBLIC` `/posts/[id]` (including with `?comment=<uuid>`), `FRIENDS`/`ONLY_ME` `/posts/[id]` (404 + `noindex, nofollow`), and private/auth routes (`/auth/sign-in`, `/auth/sign-up`, and redirect/guard behavior for `/feed`, `/messages`, `/notifications`, `/settings`), plus zero email leakage in unauthenticated SSR HTML.

### Out of Scope
- JSON-LD / Schema.org structured data graphs (optional enhancement not required in v1).
- Dynamic `@vercel/og` / Satori generated social share image endpoints (social cards use existing Cloudinary post images and user avatars directly).
- Sitemap index sharding (`generateSitemaps()`) beyond the single 50,000-URL sitemap cap (deferred until scale exceeds v1 thresholds).
- Multi-locale `hreflang` alternates or internationalization (v1 is English-only).
- Platform-wide E2E regression suite, security headers/CORS/rate-limit audit, and production deployment runbook (explicitly owned by `P6-S2`).
- Database schema changes or new SQL migrations (all required SEO indexes—`users_updated_at_idx` and `posts_public_updated_at_idx`—already exist from `P1-S2`).

## 3. Functional Requirements

### FR-1: Site Base URL & Canonical URL Normalization
1. `resolveSiteUrl(rawUrl?)` reads `NEXT_PUBLIC_APP_URL` (or the explicitly passed test override), validates it as an `http:` or `https:` URL, and returns its normalized origin (no trailing slash, e.g., `https://socialbook.example.com`).
2. If `NEXT_PUBLIC_APP_URL` is unset or invalid in an isolated non-production/test environment, `resolveSiteUrl` falls back cleanly to `http://localhost:3000` without crashing metadata rendering.
3. `buildCanonicalUrl(pathname, siteUrl?)` joins a leading-slash pathname onto the normalized site origin and strips query strings and hash fragments (e.g., `/u/Alice?tab=posts#top` → `https://socialbook.example.com/u/Alice` or with normalized username `/u/alice`).
4. Root layout (`apps/web/src/app/layout.tsx`) sets `metadataBase: new URL(resolveSiteUrl())`, `applicationName: APP_NAME`, `title: { default: APP_NAME, template: '%s | SocialBook' }`, default `description`, default `openGraph` (`type: 'website'`, `siteName: APP_NAME`, `locale: 'en_US'`), and default `twitter` (`card: 'summary'`).

### FR-2: Public Homepage (`/`) Metadata & Semantic Structure
1. `apps/web/src/app/page.tsx` exports `metadata` specifying:
   - `alternates: { canonical: '/' }` (resolved against `metadataBase` to the exact canonical root URL).
   - `openGraph`: `type: 'website'`, `url: buildCanonicalUrl('/')`, `siteName: APP_NAME`, `title: APP_NAME`, and description.
   - `twitter`: `card: 'summary'`, `title: APP_NAME`, and description.
   - `robots: { index: true, follow: true }`.
2. Renders valid semantic HTML landmarks (`<header>`, `<main>`, `<section>`, single `<h1>`).

### FR-3: Public User Profile (`/u/[username]`) Dynamic Metadata & Semantic Structure
1. `generateMetadata` fetches the profile strictly via `getPublicProfileByUsername(username)` (which queries `PUBLIC_USER_COLUMNS` only—never `email`, `emailVerified`, or `accounts`).
2. **Found profile:**
   - `title`: `${profile.name} (@${profile.username})` (rendered with template as `<Name> (@<username>) | SocialBook`).
   - `description`: normalized single-line `profile.bio` truncated cleanly to `<= 160` characters (with `...` when truncated), or fallback `"View ${profile.name} (@${profile.username}) on SocialBook."` when bio is empty/null.
   - `alternates.canonical`: `/u/${profile.username}` (always the canonical lowercase username, even if the request used mixed case like `/u/Alice_Dev`).
   - `openGraph`:
     - `type: 'profile'`
     - `url`: `buildCanonicalUrl(\`/u/\${profile.username}\`)`
     - `siteName`: `APP_NAME`
     - `title`: `${profile.name} (@${profile.username}) | ${APP_NAME}`
     - `description`: same safe description
     - `username`: `profile.username`
     - `images`: `[{ url: profile.image, alt: \`\${profile.name}'s profile picture\` }]` when `profile.image` is a non-empty `http(s)` URL; omitted when `profile.image` is `null`.
   - `twitter`:
     - `card`: `'summary'`
     - `title`: `${profile.name} (@${profile.username}) | ${APP_NAME}`
     - `description`: same safe description
     - `images`: `[profile.image]` when `profile.image` is present.
   - `robots`: `{ index: true, follow: true }`.
3. **Not found / old changed username:**
   - `title`: `'Profile Not Found'`
   - `robots`: `{ index: false, follow: false }`
   - Omits `openGraph`, `twitter`, and `alternates.canonical`.
   - Page component calls `notFound()` returning HTTP `404`.
4. **Semantic HTML:**
   - Unauthenticated profile view renders `<header>` (`PublicHeader`), `<main id="main-content">`, a single `<h1>` (`profile.name`), `<section aria-label="Profile posts">` with an accessible heading (`<h2 className="sr-only">Posts</h2>`), and each post rendered within an `<article>` landmark.
   - Unauthenticated SSR HTML MUST contain zero private fields (`email`, auth provider IDs) and strictly `PUBLIC` posts only (`FRIENDS` and `ONLY_ME` posts never rendered).

### FR-4: Post Detail (`/posts/[id]`) Dynamic Metadata, Privacy Boundary & Semantic Structure
1. `generateMetadata` resolves the viewer session and fetches the post via `getPostByIdForViewer({ db }, id, session?.user.id ?? null)`.
2. **Missing, invalid UUID, or unauthorized post (`!post`):**
   - Returns `{ title: 'Post Not Found', robots: { index: false, follow: false } }` with zero `openGraph`, `twitter`, `description`, or `alternates.canonical`.
   - Note: For unauthenticated crawlers requesting a `FRIENDS` or `ONLY_ME` post, `getPostByIdForViewer(..., null)` returns `null`, so crawlers receive HTTP `404` + `noindex, nofollow` with zero indication of whether the post exists.
3. **Authenticated viewer accessing a non-public post (`post.visibility !== 'PUBLIC'`, i.e., `FRIENDS` or `ONLY_ME`):**
   - Returns `{ title: 'Private Post', robots: { index: false, follow: false } }` (or generic non-leaking title without post content or excerpt).
   - Strictly omits `description`, `openGraph`, `twitter`, and `alternates.canonical` so private post text, author bio, or media URLs are never placed into meta tags or cached by link unfurlers.
4. **Public post (`post.visibility === 'PUBLIC'`):**
   - `title`: `${post.author.name} (@${post.author.username}) on ${APP_NAME}` (rendered with layout template or absolute title cleanly without double `"| SocialBook"` duplication—e.g. `title: { absolute: \`\${post.author.name} (@\${post.author.username}) on \${APP_NAME}\` }` or `title: \`\${post.author.name} (@\${post.author.username})\`` so `<title>` is concise and never reads `"Alice on SocialBook | SocialBook"`).
     - Specifically: use `title: { absolute: \`\${post.author.name} (@\${post.author.username}) on \${APP_NAME}\` }` so the rendered `<title>` is cleanly `Alice (@alice) on SocialBook`!
   - `description`: `buildPostMetaDescription(post)` (whitespace-collapsed excerpt <= 155 chars, or photo count / shared post summary / safe fallback).
   - `alternates.canonical`: `/posts/${post.id}` (resolved via `metadataBase` to `${siteOrigin}/posts/${post.id}`; ignores `?comment=<uuid>` or any other query parameter so comment deep-links consolidate SEO signals to the canonical post URL).
   - **Social Card Images Selection (up to 4):**
     - If `post.media.length > 0`, map up to 4 attached `post.media` items (`url: m.secureUrl`, optional `width`/`height` when positive numbers, `alt: \`Photo \${index + 1} by \${post.author.name}\``).
     - Else if `post.isShare && post.sharedPost?.status === 'AVAILABLE' && post.sharedPost.post.media.length > 0`, map up to 4 images from `post.sharedPost.post.media`.
     - Else if `post.author.image`, include `[{ url: post.author.image, alt: \`\${post.author.name}'s profile picture\` }]` as fallback for `openGraph.images` (with `twitter.card: 'summary'`).
   - `openGraph`:
     - `type: 'article'`
     - `url`: `buildCanonicalUrl(\`/posts/\${post.id}\`)`
     - `siteName`: `APP_NAME`
     - `title`: `${post.author.name} (@${post.author.username}) on ${APP_NAME}`
     - `description`: `buildPostMetaDescription(post)`
     - `publishedTime`: `post.createdAt`
     - `modifiedTime`: `post.editedAt ?? post.updatedAt`
     - `authors`: `[buildCanonicalUrl(\`/u/\${post.author.username}\`)]`
     - `images`: resolved images array when non-empty.
   - `twitter`:
     - `card`: `'summary_large_image'` when post or embedded shared post has attached photo `media`, else `'summary'`.
     - `title`: `${post.author.name} (@${post.author.username}) on ${APP_NAME}`
     - `description`: `buildPostMetaDescription(post)`
     - `images`: resolved image URLs when non-empty.
   - `robots`: `{ index: true, follow: true }`.
5. **Semantic HTML on `/posts/[id]`:**
   - Unauthenticated post page renders `<header>` (`PublicHeader`), `<main id="main-content">`, an accessible `<h1>` (`Post by ${post.author.name} (@${post.author.username})`, visually hidden with `sr-only` to preserve the clean Facebook post-detail layout), `<article>` for the post card with `<time dateTime={post.createdAt}>`, and `<section>` with `<h2>` for comments.

### FR-5: Authenticated & Auth Routes `noindex, nofollow` Enforcement
1. Every authenticated and authentication route MUST export `robots: { index: false, follow: false }` (via shared `NOINDEX_ROBOTS`):
   - `/feed`
   - `/friends`
   - `/messages`
   - `/notifications`
   - `/search`
   - `/settings`
   - `/auth/sign-in`
   - `/auth/sign-up`
2. Authenticated routes (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`) remain strictly protected by server-side `requirePageSession` redirects to `/auth/sign-in` so unauthenticated crawlers can never render private page content.

### FR-6: Dynamic `/robots.txt` (`apps/web/src/app/robots.ts`)
1. Served at `GET /robots.txt` via Next.js App Router `MetadataRoute.Robots` (`export default function robots(): MetadataRoute.Robots`).
2. Emits:
   - `User-Agent: *`
   - `Allow: /`
   - `Disallow` rules for all non-public and system paths:
     - `/feed`
     - `/friends`
     - `/messages`
     - `/notifications`
     - `/search`
     - `/settings`
     - `/api`
     - `/auth`
   - `Sitemap: ${resolveSiteUrl()}/sitemap.xml`
3. Marked `export const dynamic = 'force-dynamic'` (or runtime-derived from `NEXT_PUBLIC_APP_URL`) so staging/production deployments always advertise their exact deployed domain in the `Sitemap:` directive without rebuild drift.

### FR-7: Dynamic `/sitemap.xml` (`apps/web/src/app/sitemap.ts` & `apps/web/src/lib/sitemap.ts`)
1. Served at `GET /sitemap.xml` via Next.js App Router `MetadataRoute.Sitemap` with `export const dynamic = 'force-dynamic'` (preventing build-time DB coupling and ensuring newly published public profiles and `PUBLIC` posts appear immediately, while deleted or privatized posts disappear immediately).
2. Powered by a dependency-injected helper `buildSitemapEntries(deps)`:
   - Queries `users` selecting **only** `{ username: users.username, updatedAt: users.updatedAt }` ordered by `desc(users.updatedAt)` with `.limit(SITEMAP_MAX_USERS)` (`10_000`), hitting `users_updated_at_idx`.
   - Queries `posts` selecting **only** `{ id: posts.id, updatedAt: posts.updatedAt }` filtered by `eq(posts.visibility, 'PUBLIC')` ordered by `desc(posts.updatedAt)` with `.limit(SITEMAP_MAX_PUBLIC_POSTS)` (`10_000`), hitting partial index `posts_public_updated_at_idx`.
   - Runs both queries concurrently via `Promise.all`.
3. Returns valid `MetadataRoute.Sitemap` entries:
   - Homepage entry: `{ url: buildCanonicalUrl('/', siteUrl), lastModified: latestTimestamp, changeFrequency: 'daily', priority: 1 }`
   - Public profile entries: `{ url: buildCanonicalUrl(\`/u/\${user.username}\`, siteUrl), lastModified: user.updatedAt, changeFrequency: 'weekly', priority: 0.7 }`
   - Public post entries: `{ url: buildCanonicalUrl(\`/posts/\${post.id}\`, siteUrl), lastModified: post.updatedAt, changeFrequency: 'weekly', priority: 0.8 }`
4. Strictly excludes:
   - Any post with `visibility = 'FRIENDS'` or `visibility = 'ONLY_ME'`.
   - Any authenticated route (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`), auth route (`/auth/*`), or API route (`/api/*`).
   - Any private user fields (`email`, `id` on user entries).
5. If PostgreSQL is temporarily unreachable or errors unexpectedly, logs a sanitized structured warning via `createLogger('sitemap')` without leaking credentials/SQL details and safely degrades to returning at minimum the homepage entry (or rethrows cleanly without leaking DB details in HTTP response — returning the homepage entry ensures `/sitemap.xml` stays valid XML without exposing internal errors).

## 4. Data & Interface Contracts

### Database Schema & Index Impacts
- **Zero schema or migration changes required.** Uses existing tables and indexes from `packages/db`:
  - `users` (`username`, `updated_at`) — indexed by `users_updated_at_idx` (`ON users (updated_at DESC)`) and `users_username_unique`.
  - `posts` (`id`, `visibility`, `updated_at`) — indexed by partial index `posts_public_updated_at_idx` (`ON posts (updated_at DESC) WHERE visibility = 'PUBLIC'`).
  - `PUBLIC_USER_COLUMNS` from `@repo/db` remains the mandatory projection for `/u/[username]` queries.

### Application Module & Route Contracts

| Artifact / Route | Type | Contract Summary |
|---|---|---|
| `apps/web/src/lib/seo.ts` | Pure helper module | Exports `DEFAULT_SITE_URL`, `NOINDEX_ROBOTS`, `INDEX_FOLLOW_ROBOTS`, `SITEMAP_MAX_USERS`, `SITEMAP_MAX_PUBLIC_POSTS`, `resolveSiteUrl`, `buildCanonicalUrl`, `truncateMetaDescription`, `buildRootMetadata`, `buildHomeMetadata`, `buildProfileMetadata`, `buildPostMetadata`, `buildRobotsConfig` |
| `apps/web/src/lib/sitemap.ts` | Server data module | Exports `buildSitemapEntries(deps?: { db?: Database; siteUrl?: string; maxUsers?: number; maxPosts?: number; logger?: Logger })` returning `Promise<MetadataRoute.Sitemap>` |
| `apps/web/src/app/robots.ts` | Next.js Metadata Route (`GET /robots.txt`) | `export const dynamic = 'force-dynamic'`; returns `buildRobotsConfig(resolveSiteUrl())` |
| `apps/web/src/app/sitemap.ts` | Next.js Metadata Route (`GET /sitemap.xml`) | `export const dynamic = 'force-dynamic'`; returns `buildSitemapEntries()` |
| `apps/web/src/app/layout.tsx` | Root Layout | Uses `buildRootMetadata()` including `metadataBase`, `openGraph`, `twitter` |
| `apps/web/src/app/page.tsx` | Public Homepage (`/`) | Exports `metadata = buildHomeMetadata()` |
| `apps/web/src/app/u/[username]/page.tsx` | Public Profile Page | `generateMetadata` delegates to `buildProfileMetadata(profile)` |
| `apps/web/src/app/posts/[id]/page.tsx` | Post Detail Page | `generateMetadata` delegates to `buildPostMetadata(post)` |

### Robots.txt Output Contract (`GET /robots.txt`)
```text
User-Agent: *
Allow: /
Disallow: /feed
Disallow: /friends
Disallow: /messages
Disallow: /notifications
Disallow: /search
Disallow: /settings
Disallow: /api
Disallow: /auth

Sitemap: <NEXT_PUBLIC_APP_URL>/sitemap.xml
```

### Sitemap.xml Output Contract (`GET /sitemap.xml`)
- HTTP `200 OK`, `Content-Type: application/xml` (generated by Next.js App Router).
- Contains `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` with `<url><loc>...</loc><lastmod>...</lastmod><changefreq>...</changefreq><priority>...</priority></url>` entries for `/`, `/u/<username>`, and `PUBLIC` `/posts/<id>` only.

## 5. Edge Cases, Error Handling & Security

- **Zero Private Data Leakage:**
  - `getPublicProfileByUsername` selects strictly `PUBLIC_USER_COLUMNS`; `buildProfileMetadata` only accepts `PublicUserProfile` (which has no `email` property).
  - `buildSitemapEntries` selects only `users.username`, `users.updatedAt`, `posts.id`, and `posts.updatedAt`.
  - When a `PUBLIC` post's visibility is later changed to `FRIENDS` or `ONLY_ME`, it immediately disappears from `/sitemap.xml` on the next request and immediately stops emitting public Open Graph/canonical metadata (and returns `404` + `noindex, nofollow` to unauthenticated visitors/crawlers).
  - When an authenticated friend or owner views a `FRIENDS` or `ONLY_ME` post, `<meta name="robots" content="noindex, nofollow">` is emitted and **no** `og:description`, `og:image`, `twitter:image`, or canonical tag is rendered for the private post content.
  - When a `PUBLIC` post is a reshare of a post that was later deleted or switched to `FRIENDS`/`ONLY_ME` (`sharedPost.status === 'UNAVAILABLE'`), `buildPostMetadata` does not include unavailable original post text or media in Open Graph/Twitter tags.
- **Canonical URL Deduplication:**
  - Deep-linked comment URLs (`/posts/<id>?comment=<commentId>#comment-<commentId>`) emit `<link rel="canonical" href="<origin>/posts/<id>">` without the `?comment=` query parameter.
  - Mixed-case username visits (`/u/Alice_Dev`) emit `<link rel="canonical" href="<origin>/u/alice_dev">` using the stored lowercase `profile.username`.
  - `NEXT_PUBLIC_APP_URL` with trailing slash (`https://socialbook.app/`) or subdirectory/port (`http://127.0.0.1:3100/`) normalizes cleanly to exact origin without double slashes.
- **Image URL Safety in Open Graph / Twitter Metadata:**
  - Only `http:` / `https:` URLs (such as verified Cloudinary `secureUrl` or Google avatar URLs) are accepted into `openGraph.images` / `twitter.images`; malformed or non-HTTP schemes (`javascript:`, `data:`) are stripped.
- **No Double Brand Suffix in `<title>`:**
  - Profile page title (`Alice (@alice) | SocialBook`) and post detail title (`Alice (@alice) on SocialBook`) never duplicate `"| SocialBook | SocialBook"`.
- **Resilience & Build Safety:**
  - Both `robots.ts` and `sitemap.ts` declare `export const dynamic = 'force-dynamic'` so `pnpm build` succeeds without requiring a live PostgreSQL connection during static generation, and runtime changes (new users, new public posts, deleted accounts, visibility flips) take effect immediately.
  - If `buildSitemapEntries` encounters a DB error, it logs via structured logger (without raw secrets/SQL dumps) and degrades safely to the homepage entry rather than returning a 500 stack trace.

## 6. Acceptance Criteria

- [ ] **AC-1 (Root & Homepage Metadata):** `apps/web/src/app/layout.tsx` configures `metadataBase` from `NEXT_PUBLIC_APP_URL`, default Open Graph, and default Twitter card metadata; `/` renders SSR `<title>`, `<meta name="description">`, `<meta property="og:title">`, `<meta property="og:url">`, `<link rel="canonical">`, and indexable robots directives without double-slash URLs.
- [ ] **AC-2 (Public Profile SEO & Canonicalization):** Unauthenticated requests to `/u/[username]` render accurate SSR `<title>`, `<meta name="description">`, Open Graph `profile` tags (`og:type="profile"`, `og:title`, `og:description`, `og:url`, avatar `og:image` when set), Twitter card tags, normalized lowercase `<link rel="canonical" href=".../u/<username>">`, semantic HTML (`<header>`, `<main>`, single `<h1>`, `<section>`, `<article>`), and strictly zero exposure of private user fields (`email`, auth provider data). Missing or former usernames return HTTP `404` with `<meta name="robots" content="noindex, nofollow">`.
- [ ] **AC-3 (Public Post SEO, OG Images & Query-Param Canonical Stripping):** Unauthenticated requests to a `PUBLIC` `/posts/[id]` (including with `?comment=<uuid>`) render accurate SSR `<title>` (without duplicate brand suffix), `<meta name="description">`, Open Graph `article` tags (`og:type="article"`, `og:title`, `og:description`, `og:url`, `article:published_time`, attached photo `og:image` URLs up to 4), Twitter card (`summary_large_image` when media present, `summary` otherwise), canonical `<link rel="canonical" href=".../posts/<id>">` stripping query parameters, and valid semantic landmarks (`<header>`, `<main>`, `<h1>`, `<article>`, `<time dateTime>`, comments `<section>`).
- [ ] **AC-4 (Private Post & Authenticated Route Privacy Boundary):** Unauthenticated requests to `FRIENDS` and `ONLY_ME` posts return HTTP `404` with `noindex, nofollow` and zero private content; authenticated requests to `FRIENDS`/`ONLY_ME` posts emit `<meta name="robots" content="noindex, nofollow">` with no `og:description`/`og:image`/canonical leakage. All authenticated and auth routes (`/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/auth/sign-in`, `/auth/sign-up`) explicitly emit `noindex, nofollow`.
- [ ] **AC-5 (Dynamic `/robots.txt`):** `GET /robots.txt` returns HTTP `200` disallowing `/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/api`, and `/auth`, allowing `/`, and referencing `${NEXT_PUBLIC_APP_URL}/sitemap.xml`.
- [ ] **AC-6 (Dynamic `/sitemap.xml`):** `GET /sitemap.xml` returns valid XML (`HTTP 200`) containing `/`, registered public profile URLs (`/u/<username>`), and `PUBLIC` post URLs (`/posts/<id>`) queried via existing indexed columns (`users_updated_at_idx`, `posts_public_updated_at_idx`), while strictly excluding `FRIENDS` posts, `ONLY_ME` posts, auth routes, API routes, private pages, and private user fields.
- [ ] **AC-7 (Automated Verification Suite):** Unit tests (`seo.test.ts`), live PostgreSQL integration test (`seo.integration.test.ts`), and Playwright E2E test (`e2e/seo.spec.ts`) verify all metadata, canonical URL, Open Graph, `robots.txt`, `sitemap.xml`, semantic HTML, and privacy-boundary guarantees; `pnpm test`, `pnpm lint`, `pnpm typecheck`, and `pnpm build` all pass cleanly.
