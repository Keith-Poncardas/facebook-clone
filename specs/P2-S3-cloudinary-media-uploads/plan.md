# Implementation Plan: P2-S3 — Server-Validated Cloudinary Upload Pipeline (`media_assets`)

## 1. Technical Approach

### 1.1 Architectural Boundaries & Reuse
- **Shared Contracts (`@repo/shared`):** Reuse `LIMITS.POST_IMAGE_MAX_BYTES` (`4_194_304`), `LIMITS.AVATAR_IMAGE_MAX_BYTES` (`2_097_152`), `LIMITS.POST_MAX_IMAGES` (`4`), `POST_IMAGE_MIME_TYPES`, `AVATAR_IMAGE_MIME_TYPES`, `MEDIA_PURPOSES`, `mediaPurposeSchema`, `mediaUploadMetadataSchema`, `formatZodEnvError`, and `AppError`.
- **Server-Only Infrastructure (`@repo/shared/server` & `apps/web/src/lib/`):**
  - Reuse `RATE_LIMIT_POLICIES.uploads` (`20` uploads per `10 min`, `failureMode: 'closed'`), `checkRateLimit`, `buildRateLimitHeaders`, `getRedisClient`, and `createLogger`.
  - Reuse `assertSameOrigin` (`csrf.ts`), `requireApiSession` (`auth-guards.ts`), `createRateLimitResponse`, and `handleApiError` (`api-error.ts`).
  - Keep all Cloudinary env/signing/upload/delete code strictly server-only in `apps/web/src/lib/` with runtime browser guards (`typeof window !== 'undefined'`) and zero `NEXT_PUBLIC_` exposure.
- **Zero Extra Third-Party SDK Bloat:** Implement Cloudinary's signed Upload API (`/v1_1/<cloud>/image/upload`) and Destroy API (`/v1_1/<cloud>/image/destroy`) directly with Node.js `node:crypto` (`SHA-1` signature) and standard `fetch` + `FormData` + `Blob` + `AbortSignal.timeout`. This avoids third-party SDK deprecation/bundling overhead, keeps serverless cold starts minimal, and makes HTTP calls cleanly injectable for deterministic unit and integration testing.

### 1.2 Module Design
1. **Cloudinary Environment (`apps/web/src/lib/cloudinary-env.ts`):**
   - `cloudinaryEnvSchema` validating non-empty trimmed `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.
   - `parseCloudinaryEnv(env)` formatting errors via `formatZodEnvError('@repo/web:cloudinary', result.error)` without echoing raw credentials.
   - `getCloudinaryEnv()` lazily reading `process.env` (so `next build` stays secret-free).
   - `isCloudinaryConfigured(env?)` helper returning boolean without throwing.
2. **Server-Side Binary & Cap Validation (`apps/web/src/lib/media-validation.ts`):**
   - `MULTIPART_MAX_CONTENT_LENGTH_BYTES = 4_600_000` (early guard under Vercel's 4.5 MB body ceiling).
   - `detectImageMimeFromMagicBytes(bytes: Uint8Array): PostImageMimeType | null`:
     - JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`), GIF (`GIF87a` / `GIF89a`), WebP (`RIFF....WEBP` + `VP8 ` / `VP8L` / `VP8X`).
   - `validateImageUpload({ bytes, purpose, declaredMimeType })`:
     - Validates `purpose` (`400`), non-empty buffer (`400`), purpose byte cap (`413`), magic bytes (`415`), declared-vs-detected MIME agreement (`415`), avatar no-GIF policy (`415`), and final cross-check via `mediaUploadMetadataSchema`.
3. **Cloudinary Signed Upload & Best-Effort Delete (`apps/web/src/lib/cloudinary.ts`):**
   - `buildCloudinarySignature(params, apiSecret)`: sorts defined non-empty params alphabetically, joins `k=v` with `&`, appends `apiSecret`, and returns hex `SHA-1` digest.
   - `uploadImageToCloudinary(input, options?)`:
     - Builds purpose-specific folder (`socialbook/posts/${userId}` / `socialbook/avatars/${userId}`), UUIDv7 `public_id`, `allowed_formats`, and EXIF-stripping / dimension-bounding `transformation` (`c_limit,w_2048,h_2048,q_auto:good` for posts; `c_limit,w_512,h_512,q_auto:good` for avatars).
     - Sends signed `multipart/form-data` request to Cloudinary with 15s timeout.
     - Validates HTTPS `secure_url` and returns `{ cloudinaryPublicId, secureUrl, width, height, bytes, format }`.
     - Translates upstream HTTP/network errors into sanitized `AppError.serviceUnavailable(...)` while logging structured diagnostics with zero secret values.
   - `deleteCloudinaryAsset(publicId, options?)` & `deleteCloudinaryAssetsBestEffort(publicIds, options?)`:
     - Sends signed destroy request (`invalidate: 'true'`, 10s timeout).
     - Treats `'ok'` and `'not found'` as safe cleanup outcomes; logs structured warnings on errors and returns `{ deleted, failed }` without ever throwing.
4. **`media_assets` Ownership & Attachment Helpers (`apps/web/src/lib/media-assets.ts`):**
   - Accepts `Database` or Drizzle transaction handle (`DbOrTx`) so callers can run inside transactions seamlessly.
   - `verifyOwnedAvatarAsset(db, { assetId, ownerId })` → `404` missing, `403` foreign owner, `400` wrong purpose.
   - `verifyOwnedPostAssets(db, { assetIds, ownerId, existingPostId? })` → `400` (`> 4` or duplicates or wrong purpose), `404` missing, `403` foreign owner, `409` already attached to another post; returns assets in caller's requested order.
   - `syncPostMediaAttachments(tx, { postId, ownerId, assetIds })` → verifies ownership, deletes removed rows (collecting their `cloudinaryPublicId`s), safely clears `attached_post_id`/`display_order` on kept rows before assigning final `0..n-1` indices to avoid partial unique index collisions on reorder.
   - `collectUserMediaPublicIds(db, ownerId)` → returns all `cloudinaryPublicId`s owned by `ownerId`.
5. **Upload Route Handler (`apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/app/api/uploads/route.ts`):**
   - Injectable factory `createUploadRouteHandler(deps)` enforcing:
     1. `assertSameOrigin(request)` (`403`)
     2. `requireApiSession(request.headers)` (`401`)
     3. `checkRateLimit(redis, RATE_LIMIT_POLICIES.uploads, active.user.id)` (`429` + `Retry-After` + `X-RateLimit-*`, fail-closed `503`)
     4. `multipart/form-data` check (`415`/`400`) + early `Content-Length > 4_600_000` check (`413`)
     5. Single-file extraction (`formData.getAll('file')` must have length `1` and be a `File`; `0` or `> 1` → `400`) + `purpose` validation (`400`)
     6. `validateImageUpload` (`400` / `413` / `415`) before calling Cloudinary
     7. `uploadImageToCloudinary` + `INSERT INTO media_assets` (on DB insert error, best-effort `deleteCloudinaryAsset(uploaded.cloudinaryPublicId)` rollback)
     8. `201 Created` JSON `{ asset: { id, purpose, secureUrl, mimeType, byteSize, width, height, createdAt } }` with `Cache-Control: no-store` and `X-RateLimit-*` headers.
   - `apps/web/src/app/api/uploads/route.ts` exports `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, and `POST = createUploadRouteHandler()`.

## 2. Planned File Changes

### Create
- `apps/web/src/lib/cloudinary-env.ts` — Lazy Zod validation for server-only Cloudinary credentials.
- `apps/web/src/lib/media-validation.ts` — Pure magic-byte signature detection, MIME anti-spoofing, and byte-size cap enforcement.
- `apps/web/src/lib/cloudinary.ts` — Server-only signed Cloudinary upload and best-effort asset deletion service.
- `apps/web/src/lib/media-assets.ts` — Reusable `media_assets` ownership, avatar verification, transactional post attachment/reordering, and user asset collection helpers.
- `apps/web/src/lib/upload-route-handler.ts` — Injectable `POST /api/uploads` route handler with CSRF, auth, Redis rate limiting, single-file validation, Cloudinary upload, DB persistence, and orphan rollback.
- `apps/web/src/app/api/uploads/route.ts` — Next.js App Router `POST /api/uploads` endpoint.
- `apps/web/src/__tests__/media-validation.test.ts` — Comprehensive security tests for magic bytes, spoofed files (HTML, SVG, PE/ELF, PDF, ZIP), MIME mismatches, GIF avatar rejection, and exact size cap boundaries.
- `apps/web/src/__tests__/cloudinary.test.ts` — Unit tests for Cloudinary env validation (no secret leaks), SHA-1 signature generation, signed upload params/sanitization, best-effort deletion error tolerance, and static client-bundle secret isolation check.
- `apps/web/src/__tests__/upload-route.test.ts` — Unit & security tests for `POST /api/uploads` (CSRF `403`, unauth `401`, rate limit `429`/`503`, multi-file `400`, oversized `413`, spoofed/GIF-avatar `415`, DB failure Cloudinary rollback, valid `201` excluding `cloudinaryPublicId`).
- `apps/web/src/__tests__/uploads.integration.test.ts` — Live PostgreSQL + Upstash Redis integration tests verifying real `media_assets` persistence & DB constraints, live Redis upload throttling, cross-user asset hijacking rejection (`403`), already-attached conflict (`409`), transactional post-image reordering & deletion (`0..3` unique index safety), and avatar ownership validation.

### Modify
- None (no schema migrations, no UI changes, and `next.config.ts` / `security-headers.ts` already whitelist `https://res.cloudinary.com`).

## 3. Data & Migration Plan
- **None.** `media_assets` table, `media_purpose_enum`, byte-size check constraints, attachment check constraints, and partial unique `(attached_post_id, display_order)` index already exist in `packages/db` from `P1-S2`.

## 4. Verification & Test Strategy

| Acceptance Criterion | Verification Method & Automated Tests |
|---|---|
| **AC-1 (Valid Post Image & Avatar Uploads)** | `upload-route.test.ts` + `uploads.integration.test.ts` verifying valid JPEG/PNG/WebP/GIF `POST_IMAGE` (`<= 4 MB`) and JPEG/PNG/WebP `AVATAR` (`<= 2 MB`) upload, insert `media_assets` row owned by caller (`attached_post_id = NULL`), and return `201` (`Cache-Control: no-store`, `X-RateLimit-*`, no `cloudinaryPublicId`). |
| **AC-2 (Server-Side Anti-Spoofing & Cap Enforcement)** | `media-validation.test.ts` + `upload-route.test.ts` verifying spoofed HTML/SVG/PE(`MZ`)/ELF/PDF/ZIP renamed to `.jpg`, MIME mismatch, GIF with `purpose=AVATAR`, empty files, `> 1` files, `4 MB + 1` post image, and `2 MB + 1` avatar are all rejected (`400`/`413`/`415`) with mock uploader asserted `not.toHaveBeenCalled()`. |
| **AC-3 (Auth, CSRF & Redis Upload Rate Limiting)** | `upload-route.test.ts` (`403` cross-origin, `401` unauth, `429` + `Retry-After`, `503` fail-closed) + `uploads.integration.test.ts` exercising live Redis `RATE_LIMIT_POLICIES.uploads` sliding-window enforcement. |
| **AC-4 (Best-Effort Deletion & Rollback)** | `cloudinary.test.ts` (signed destroy `invalidate=true`, `'ok'`/`'not found'`, network/500 failure returns `{ deleted, failed }` without throwing) + `upload-route.test.ts` verifying DB insert failure invokes `deleteCloudinaryAsset` rollback. |
| **AC-5 (`media_assets` Ownership & Anti-Hijacking)** | `uploads.integration.test.ts` against live PostgreSQL verifying `verifyOwnedAvatarAsset` (`404`/`403`/`400`), `verifyOwnedPostAssets` (`403` cross-user hijacking, `409` already attached to another post, `400` >4 or duplicates or AVATAR purpose), `syncPostMediaAttachments` (reordering `[A, B]` -> `[B, A]` and removing images returning `removedPublicIds`), and `collectUserMediaPublicIds`. |
| **AC-6 (Zero Client Exposure of Cloudinary Secrets)** | `cloudinary.test.ts` verifying `formatZodEnvError` never echoes secrets, runtime browser guard throws if `window` exists, static scan of all `apps/web/src/components/**` and `'use client'` files confirms zero imports of `cloudinary*` and zero `NEXT_PUBLIC_CLOUDINARY_*` references, and `next build` succeeds cleanly without Cloudinary env vars. |
| **AC-7 (Automated Test Coverage)** | `atool verify P2-S3 --json` (`pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`) + `pnpm web:test:integration` all exit `0`. |
