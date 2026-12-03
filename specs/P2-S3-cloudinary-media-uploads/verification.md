# Verification Report: P2-S3 — Server-Validated Cloudinary Upload Pipeline (`media_assets`)

## 1. Acceptance Criteria Audit

- [x] **AC-1 (Valid Post Image & Avatar Uploads):** Authenticated same-origin `POST /api/uploads` accepts valid single post images (`<= 4 MB`, JPEG/PNG/WebP/GIF) and avatars (`<= 2 MB`, JPEG/PNG/WebP), performs signed server-side Cloudinary upload with EXIF-stripping/dimension-bounding transformations, persists a `media_assets` row owned by the caller (`attached_post_id = NULL`, `display_order = NULL`), and returns HTTP `201` (`Cache-Control: no-store`, `X-RateLimit-*`) with safe asset metadata excluding internal `cloudinaryPublicId`. — *Evidence: `apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/app/api/uploads/route.ts`, `apps/web/src/lib/cloudinary.ts`, `apps/web/src/__tests__/upload-route.test.ts` (4/4 passed), `apps/web/src/__tests__/cloudinary.test.ts` (6/6 passed), and `apps/web/src/__tests__/uploads.integration.test.ts` (live PostgreSQL `media_assets` insert passed).*
- [x] **AC-2 (Server-Side Anti-Spoofing & Cap Enforcement):** Spoofed files (HTML, SVG, PE `.exe` `MZ`, Linux ELF, PDF, ZIP, and RIFF AVI renamed to `.jpg`), declared-vs-detected MIME mismatches, GIF files uploaded with `purpose=AVATAR`, empty files, invalid purposes, multi-file requests (`> 1` file), and oversized payloads (`> 4 MB` post / `> 2 MB` avatar / `> 4.6 MB` multipart `Content-Length`) are rejected server-side (`400` / `413` / `415`) **before** Cloudinary is ever invoked. — *Evidence: `apps/web/src/lib/media-validation.ts`, `apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/__tests__/media-validation.test.ts` (4/4 passed), and `apps/web/src/__tests__/upload-route.test.ts` (`uploadImage` asserted `not.toHaveBeenCalled()`).*
- [x] **AC-3 (Auth, CSRF & Redis Upload Rate Limiting):** `POST /api/uploads` enforces `assertSameOrigin` (`403`), `requireApiSession` (`401`), and Redis sliding-window `RATE_LIMIT_POLICIES.uploads` (`429` with `Retry-After` and `X-RateLimit-*`, fail-closed `503` when Redis is unavailable). — *Evidence: `apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/__tests__/upload-route.test.ts`, and `apps/web/src/__tests__/uploads.integration.test.ts` (live Upstash TLS Redis throttled 4th upload in 3-upload test window with `429` + `Retry-After`).*
- [x] **AC-4 (Best-Effort Cloudinary Deletion & DB Failure Rollback):** `deleteCloudinaryAsset` and `deleteCloudinaryAssetsBestEffort` sign Cloudinary destroy requests (`invalidate=true`), treat `'ok'`/`'not found'` as clean outcomes, tolerate transient HTTP/network failures without throwing while logging structured redacted warnings, and automatically roll back newly uploaded Cloudinary assets if `INSERT INTO media_assets` fails. — *Evidence: `apps/web/src/lib/cloudinary.ts`, `apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/__tests__/cloudinary.test.ts`, and `apps/web/src/__tests__/upload-route.test.ts`.*
- [x] **AC-5 (`media_assets` Ownership & Anti-Hijacking Helpers):** `verifyOwnedAvatarAsset`, `verifyOwnedPostAssets`, `syncPostMediaAttachments`, and `collectUserMediaPublicIds` enforce ownership (`403` on cross-user hijacking), existence (`404`), purpose matching (`400`), single-post exclusivity (`409` on already-attached assets), `<= 4` unique post images (`400`), collision-safe `0..3` transactional reordering against `media_assets_post_order_uidx`, and removed-asset `cloudinaryPublicId` collection. — *Evidence: `apps/web/src/lib/media-assets.ts` and `apps/web/src/__tests__/uploads.integration.test.ts` (live PostgreSQL 18 `facebook_clone_test` passed).*
- [x] **AC-6 (Zero Client Exposure of Cloudinary Credentials):** Cloudinary env validation and upload/delete services live strictly in server-only modules (`cloudinary-env.ts`, `cloudinary.ts`) with runtime browser-execution guard, never use `NEXT_PUBLIC_CLOUDINARY_*`, never echo secrets in Zod/API errors, and pass automated static scanning across all client components. — *Evidence: `apps/web/src/lib/cloudinary-env.ts`, `apps/web/src/lib/cloudinary.ts`, `apps/web/src/__tests__/cloudinary.test.ts`, and `pnpm build`.*
- [x] **AC-7 (Automated Test Coverage):** All configured unit/security tests, lint, typecheck, production builds (`atool verify P2-S3`), and live PostgreSQL + Upstash Redis integration tests (`pnpm web:test:integration`) pass cleanly. — *Evidence: Automated check results below.*

## 2. Design Compliance Audit
- `N/A — non-UI API/service specification` (`workflow.design.enabled: false`; UI upload widgets arrive in `P2-S4` and `P3-S2`).

## 3. Automated Check Results (`atool verify P2-S3`)

| Check | Command | Status | Notes |
|---|---|---|---|
| Test | `pnpm test` | PASSED (11.70s) | 33 test files, 109/109 tests passed (`@repo/shared`: 20, `@repo/db`: 13, `@repo/realtime`: 10, `@repo/web`: 66) |
| Lint | `pnpm lint` | PASSED (5.25s) | 0 errors, 0 warnings across all 4 workspace packages |
| Typecheck | `pnpm typecheck` | PASSED (8.12s) | `tsc --noEmit` clean across all 4 workspace packages |
| Build | `pnpm build` | PASSED (12.36s) | Workspace builds + Next.js 16.4.6 production build succeeded (`ƒ /api/uploads` compiled cleanly) |

### Additional Spec Verification Suites
| Suite | Command | Status | Notes |
|---|---|---|---|
| Live DB + Redis + Cloudinary Integration | `RUN_LIVE_CLOUDINARY_TEST=true pnpm web:test:integration` | PASSED (4.87s) | 3 files, 6/6 tests passed against PostgreSQL 18 (`facebook_clone_test`), Upstash TLS Redis, and live Cloudinary signed upload + destroy round-trip (1773ms) |

### Remaining Notes / Follow-Ups
- Live Cloudinary credentials (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`) are configured in gitignored `.env` and verified end-to-end (signed upload returning `https://res.cloudinary.com/...` + immediate `image/destroy` cleanup returning `{ ok: true }`).
- In default CI/local `pnpm web:test:integration` runs, the live Cloudinary round-trip test remains opt-in (`RUN_LIVE_CLOUDINARY_TEST=true`) so routine test runs do not consume Cloudinary CDN quota.

## 4. Developer Sign-Off
- **Confirmed by Developer:** Yes
- **Date:** 2026-12-02
