---
artifact: spec
status: approved
version: 2
updated_at: '2026-12-02T03:58:47Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Specification: P2-S3 — Server-Validated Cloudinary Upload Pipeline (`media_assets`)

## 1. Traceability
- **Roadmap Phase:** `PHASE-2` (*Authentication, Profiles, Theme & App Shell*)
- **Specification ID:** `P2-S3` (`cloudinary-media-uploads`)
- **Depends On:** `P2-S1` (`IMPLEMENTED`)
- **Project Context & Database References:**
  - `docs/context/project-context.md` Section 4.10 (Image Uploads — Cloudinary Only, Two Surfaces: Post Images `<= 4 MB` JPEG/PNG/WebP/GIF & Avatars `<= 2 MB` JPEG/PNG/WebP no GIF, Single-File `/api/uploads`, `media_assets` Ownership, Best-Effort CDN Cleanup)
  - `docs/context/project-context.md` Section 6 (External Integrations — Cloudinary Server-Side Signed Uploads & Deletion)
  - `docs/context/project-context.md` Section 7.1 (File Upload Security — Server-Side MIME + Magic-Byte Signature Validation, Size Caps, Rate Limiting, CSRF Protection, Zero Client Exposure of Secrets)
  - `docs/database/architecture.md` Section 2.2 (`media_assets` schema) and Section 4.1 (Media Asset Limits & Integrity Constraints)
  - `.agentic/memory/decisions.md` `ADR-006`, `ADR-007`, `ADR-008`
  - `docs/roadmap/roadmap.yaml` (`P2-S3`)

## 2. Objective & Scope

### Objective
Build the Vercel-compatible, server-validated single-file image upload pipeline (`POST /api/uploads`), server-only Cloudinary signed upload and best-effort asset deletion service, and reusable `media_assets` ownership and post-attachment verification helpers in `apps/web`—strictly limiting uploads to post images (`<= 4 MB`, JPEG/PNG/WebP/GIF) and user avatars (`<= 2 MB`, JPEG/PNG/WebP, no GIF) with zero exposure of Cloudinary credentials to client bundles.

### In Scope
- **Server-Only Cloudinary Environment Config (`apps/web/src/lib/cloudinary-env.ts`):**
  - Lazy Zod validation for `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` (never prefixed with `NEXT_PUBLIC_`), formatted via `@repo/shared` `formatZodEnvError` without leaking raw secret values, and deferred from module import time so `next build` succeeds without runtime CDN secrets.
- **Server-Side Magic-Byte, MIME & Size Validation (`apps/web/src/lib/media-validation.ts`):**
  - Binary magic-byte signature detection supporting exclusively:
    - JPEG (`FF D8 FF`) → `image/jpeg`
    - PNG (`89 50 4E 47 0D 0A 1A 0A`) → `image/png`
    - GIF (`GIF87a` / `GIF89a`) → `image/gif`
    - WebP (`RIFF....WEBP` with valid `VP8 ` / `VP8L` / `VP8X` chunk) → `image/webp`
  - Enforces byte size caps (`POST_IMAGE <= 4,194,304` bytes; `AVATAR <= 2,097,152` bytes; empty `0`-byte files rejected).
  - Rejects spoofed files (e.g., HTML, SVG, PDF, ZIP, PE/ELF executables renamed to `.jpg`/`.png`), MIME/magic-byte mismatches (e.g., PNG bytes claiming `image/jpeg`), and GIF files when `purpose === 'AVATAR'`, all **before** Cloudinary is called.
  - Cross-validates final metadata against `@repo/shared` `mediaUploadMetadataSchema`.
- **Server-Only Cloudinary Signed Upload & Best-Effort Deletion Service (`apps/web/src/lib/cloudinary.ts`):**
  - Signed server-side upload to Cloudinary (`resource_type: 'image'`, purpose-scoped folders `socialbook/posts/<userId>` and `socialbook/avatars/<userId>`, UUIDv7-generated `public_id` avoiding untrusted filename/path injection, format allowlists, and re-encoding/metadata-stripping transformations).
  - Best-effort asset deletion (`deleteCloudinaryAsset` / `deleteCloudinaryAssetsBestEffort`) using Cloudinary's signed destroy API (`invalidate: true`): logs structured warnings via `@repo/shared/server` `createLogger('cloudinary')` on transient CDN failures without throwing or blocking database commits.
  - Strictly server-only (protected against client-bundle imports; zero Cloudinary keys or secrets ever serialized to client code or API responses).
- **Authenticated Single-File Upload Route (`apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/app/api/uploads/route.ts`):**
  - `POST /api/uploads` enforcing in strict order:
    1. CSRF origin validation via `assertSameOrigin(request)` (`403`).
    2. Better Auth session guard via `requireApiSession(request.headers)` (`401`).
    3. Redis sliding-window upload rate limiting via `RATE_LIMIT_POLICIES.uploads` (`20` uploads per `10 minutes`, `failureMode: 'closed'`, keyed by `active.user.id`) → `429` + `Retry-After` + `X-RateLimit-*`.
    4. `multipart/form-data` check + early `Content-Length` guard (`<= 4.5 MB` Vercel body ceiling) → `413` on oversized requests.
    5. Strict **single-file** extraction (`file` field must contain exactly 1 `File` entry; `0` or `> 1` files rejected with `400`) and `purpose` validation (`'POST_IMAGE' | 'AVATAR'`).
    6. Magic-byte, MIME, and purpose-specific byte-size validation (`400` / `413` / `415`) before calling Cloudinary.
    7. Cloudinary signed upload + `media_assets` insert in PostgreSQL (`owner_id = active.user.id`, `attached_post_id = NULL`, `display_order = NULL`). If DB persistence fails after Cloudinary upload, performs best-effort rollback deletion of the uploaded Cloudinary asset.
    8. Returns HTTP `201 Created` with `Cache-Control: no-store`, `X-RateLimit-*` headers, and safe `asset` metadata (excluding internal `cloudinaryPublicId`).
- **`media_assets` Ownership & Attachment Helpers (`apps/web/src/lib/media-assets.ts`):**
  - `verifyOwnedAvatarAsset(db, { assetId, ownerId })` — verifies existence (`404`), caller ownership (`403`), and `purpose === 'AVATAR'` (`400`).
  - `verifyOwnedPostAssets(db, { assetIds, ownerId, existingPostId? })` — enforces `<= 4` deduplicated IDs (`400`), existence (`404`), caller ownership (`403`), `purpose === 'POST_IMAGE'` (`400`), and not already attached to a different post (`409`), returning records in caller-specified display order.
  - `syncPostMediaAttachments(tx, { postId, ownerId, assetIds })` — transactional helper for `P3-S2` post create/edit that attaches verified assets with `display_order` `0..3`, deletes removed `media_assets` rows, and returns removed `cloudinaryPublicId`s for post-commit best-effort Cloudinary deletion.
  - `collectUserMediaPublicIds(db, ownerId)` — returns all `cloudinaryPublicId`s owned by a user for `P2-S4` hybrid account deletion.
- **Automated Security, Unit & Integration Tests:**
  - Unit & security tests covering magic-byte detection (valid JPEG/PNG/WebP/GIF, spoofed HTML/SVG/PE/ELF/PDF/ZIP renamed to `.jpg`, MIME mismatch, GIF avatar rejection, exact boundary sizes `4 MB` / `4 MB + 1` / `2 MB` / `2 MB + 1`), Cloudinary env validation & signing (never leaking secrets), best-effort deletion failure tolerance, `POST /api/uploads` pipeline (CSRF `403`, unauth `401`, rate limit `429` + `Retry-After`, multi-file rejection `400`, invalid purpose `400`, oversized `413`, spoofed/GIF-avatar `415`, DB failure rollback cleanup, happy path `201`), client-bundle secret isolation check, and `media_assets` ownership helpers.
  - Live PostgreSQL + Redis integration test (`apps/web/src/__tests__/uploads.integration.test.ts`) verifying real `media_assets` persistence & DB check constraints, live Redis `RATE_LIMIT_POLICIES.uploads` enforcement, cross-user asset hijacking rejection (`403`), already-attached asset conflict (`409`), transactional post-image reordering/removal (`0..3` unique index safety), and avatar purpose enforcement against `TEST_DATABASE_URL` + `TEST_REDIS_URL` (with stubbed Cloudinary HTTP layer so CI/dev runs never burn CDN quota).

### Out of Scope
- Profile avatar UI picker, `/u/[username]`, `/settings`, and transactional account deletion workflow (`P2-S4`).
- Post composer UI, photo grid rendering, and `/api/posts` CRUD endpoints (`P3-S2`).
- Cover photo uploads or messaging file/image attachments (explicitly excluded from v1 per `project-context.md` §§4.4, 4.7, 4.10).
- Background orphan cleanup cron jobs for unattached `media_assets` (deferred post-v1; `media_assets.created_at` already supports future cleanup).
- New database migrations (`media_assets` table and all constraints already exist from `P1-S2`).

## 3. Functional Requirements

1. **Two Upload Surfaces & Strict Domain Caps:**
   - `POST_IMAGE`: allowed server-verified MIME types `image/jpeg`, `image/png`, `image/webp`, `image/gif`; max byte size `4,194,304` bytes (`4 MB`).
   - `AVATAR`: allowed server-verified MIME types `image/jpeg`, `image/png`, `image/webp` (**GIF strictly disallowed**); max byte size `2,097,152` bytes (`2 MB`).
   - Any other purpose value or media category (video, audio, PDF, SVG, document) MUST be rejected server-side before Cloudinary is called.

2. **Single-File Upload Contract (`POST /api/uploads`):**
   - Accepts `multipart/form-data` with fields:
     - `purpose`: `'POST_IMAGE' | 'AVATAR'` (required).
     - `file`: exactly one binary `File` object (required).
   - Submitting zero files, non-file string values for `file`, or more than one `file` entry in a single request MUST return `400 Bad Request`.
   - Requests whose `Content-Length` exceeds the Vercel-safe multipart ceiling (`4,600,000` bytes) or whose extracted file exceeds its purpose byte cap MUST return `413 Payload Too Large` without calling Cloudinary.

3. **Magic-Byte Verification & Anti-Spoofing:**
   - Server MUST inspect the raw binary buffer header bytes to determine the true MIME type—never trusting file extensions or client `Content-Type` alone.
   - If the buffer does not match JPEG, PNG, WebP, or GIF magic bytes (e.g., `<script>`, `<svg>`, `MZ` executable, `%PDF`, random text renamed to `photo.jpg`), return `415 Unsupported Media Type` before invoking Cloudinary.
   - If the client supplies a specific `file.type` (non-empty and not `application/octet-stream`) that disagrees with the detected magic-byte MIME type (e.g., `image/jpeg` for a PNG buffer), return `415 Unsupported Media Type`.
   - If detected MIME is `image/gif` and `purpose === 'AVATAR'`, return `415 Unsupported Media Type`.

4. **Cloudinary Signed Upload & Sanitization:**
   - Server computes an authenticated Cloudinary signature using `CLOUDINARY_API_SECRET` on the server only.
   - Uploads specify `resource_type: 'image'`, purpose-scoped folder (`socialbook/posts/<userId>` or `socialbook/avatars/<userId>`), server-generated UUIDv7 `public_id`, allowed formats, and incoming re-encoding/sanitization transformations (stripping EXIF metadata and bounding dimensions: max `2048×2048` limit for `POST_IMAGE`, `512×512` limit/crop for `AVATAR`).
   - If Cloudinary returns an error or times out, `POST /api/uploads` returns a sanitized `503 Service Unavailable` (or `500`) via `handleApiError` without leaking Cloudinary credentials, URLs with secrets, or raw upstream stack traces.

5. **Best-Effort Cloudinary Deletion:**
   - `deleteCloudinaryAsset(publicId)` and `deleteCloudinaryAssetsBestEffort(publicIds)` sign a Cloudinary destroy request with `invalidate: true`.
   - Transient network failures, missing Cloudinary env in degraded teardown, or Cloudinary `"not found"` responses MUST NOT throw uncaught errors; failures are logged via structured server logging (redacting secrets) and returned in a summary result.

6. **`media_assets` Ownership & Anti-Hijacking Enforcement:**
   - Every uploaded asset is recorded in `media_assets` with `owner_id = active.user.id`, `attached_post_id = NULL`, `display_order = NULL`.
   - Ownership helpers MUST reject:
     - Cross-user asset attachment (`asset.ownerId !== callerId`) → `403 Forbidden`.
     - Missing asset IDs → `404 Not Found`.
     - Wrong purpose (`AVATAR` attached to a post or `POST_IMAGE` attached as an avatar) → `400 Bad Request`.
     - Re-attaching a `POST_IMAGE` already attached to another post (`attachedPostId !== null && attachedPostId !== existingPostId`) → `409 Conflict`.
     - More than 4 images or duplicate asset IDs on a single post → `400 Bad Request`.

## 4. Data & Interface Contracts

### 4.1 Database Table (`media_assets` — Existing from `P1-S2`, No Migration Required)
- Columns populated by `POST /api/uploads`:
  - `id`: UUIDv7 (`generateUuidV7()`)
  - `owner_id`: authenticated `user.id`
  - `purpose`: `'POST_IMAGE' | 'AVATAR'`
  - `attached_post_id`: `NULL` (set later by `syncPostMediaAttachments` in `P3-S2`)
  - `display_order`: `NULL` (`0..3` set later when attached to a post)
  - `cloudinary_public_id`: unique Cloudinary public ID returned by Cloudinary
  - `secure_url`: HTTPS `res.cloudinary.com` delivery URL
  - `mime_type`: server-verified MIME type from magic-byte inspection
  - `byte_size`: verified file byte size (`1..4194304` or `1..2097152`)
  - `width`, `height`: integer dimensions returned by Cloudinary (nullable)

### 4.2 API Contract — `POST /api/uploads`
- **Headers:** Better Auth session cookie + same-origin `Origin` (or `Referer`) header + `Content-Type: multipart/form-data`.
- **Form Fields:** `purpose` (`POST_IMAGE` | `AVATAR`), `file` (1 image file).
- **Success Response (`201 Created`):**
  - Headers: `Cache-Control: no-store`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
  - Body:
    ```json
    {
      "asset": {
        "id": "0195b6c1-...",
        "purpose": "POST_IMAGE",
        "secureUrl": "https://res.cloudinary.com/<cloud>/image/upload/...",
        "mimeType": "image/jpeg",
        "byteSize": 245120,
        "width": 1280,
        "height": 720,
        "createdAt": "2026-12-02T03:52:00.000Z"
      }
    }
    ```
- **Error Responses (all `Cache-Control: no-store`, sanitized `ApiErrorBody`):**
  - `400 Bad Request` — missing/invalid `purpose`, missing file, `> 1` files in request, empty file, or invalid multipart payload.
  - `401 Unauthorized` — unauthenticated request.
  - `403 Forbidden` — cross-origin CSRF check failure.
  - `413 Payload Too Large` — request/file exceeds `4 MB` (`POST_IMAGE`), `2 MB` (`AVATAR`), or `4.5 MB` multipart ceiling.
  - `415 Unsupported Media Type` — spoofed/unrecognized magic bytes, declared-vs-detected MIME mismatch, or GIF uploaded as `AVATAR`.
  - `429 Too Many Requests` — Redis upload rate limit exceeded (includes `Retry-After` and `X-RateLimit-*`).
  - `503 Service Unavailable` — Redis rate limiter unavailable (`failureMode: 'closed'`) or upstream Cloudinary upload error.

### 4.3 Service & Helper Contracts
- `apps/web/src/lib/cloudinary-env.ts`: `parseCloudinaryEnv(env)`, `getCloudinaryEnv()`, `isCloudinaryConfigured(env?)`
- `apps/web/src/lib/media-validation.ts`: `detectImageMimeFromMagicBytes(bytes)`, `validateImageUpload({ bytes, purpose, declaredMimeType })`
- `apps/web/src/lib/cloudinary.ts`: `buildCloudinarySignature(params, apiSecret)`, `uploadImageToCloudinary(input, options?)`, `deleteCloudinaryAsset(publicId, options?)`, `deleteCloudinaryAssetsBestEffort(publicIds, options?)`
- `apps/web/src/lib/media-assets.ts`: `verifyOwnedAvatarAsset(db, params)`, `verifyOwnedPostAssets(db, params)`, `syncPostMediaAttachments(tx, params)`, `collectUserMediaPublicIds(db, ownerId)`

## 5. Edge Cases, Error Handling & Security

- **Zero Client Exposure of Cloudinary Secrets:** `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` exist only in server-only modules (`apps/web/src/lib/cloudinary*.ts`). Neither `cloudinaryPublicId` nor any signing parameters/keys are returned to clients or bundled into `'use client'` modules.
- **Orphan CDN Rollback on DB Failure:** If Cloudinary upload succeeds but the subsequent `INSERT INTO media_assets` fails, the route handler invokes `deleteCloudinaryAsset(uploaded.cloudinaryPublicId)` best-effort before returning the sanitized error response.
- **Reordering Unique Index Safety:** Because `media_assets` has `UNIQUE (attached_post_id, display_order) WHERE attached_post_id IS NOT NULL`, `syncPostMediaAttachments` handles reordering existing images cleanly (detaching/clearing order before assigning final `0..n-1` indices inside the transaction) so swapping image order never triggers a transient unique constraint violation.
- **Upload Rate Limit Fail-Closed:** Per `RATE_LIMIT_POLICIES.uploads` (`failureMode: 'closed'`), if Redis is unavailable during upload throttling, `POST /api/uploads` fails closed with `503 Service Unavailable` rather than allowing unbounded CDN storage abuse.
- **CSP Compatibility:** `apps/web/src/lib/security-headers.ts` and `apps/web/next.config.ts` already allow `https://res.cloudinary.com` in `img-src` and `images.remotePatterns`; `uploadImageToCloudinary` validates that Cloudinary returns an `https://` `secure_url`.

## 6. Acceptance Criteria

- [ ] **AC-1 (Valid Post Image & Avatar Uploads):** Authenticated same-origin `POST /api/uploads` accepts valid single post images (`<= 4 MB`, JPEG/PNG/WebP/GIF) and avatars (`<= 2 MB`, JPEG/PNG/WebP), performs signed server-side Cloudinary upload with sanitization transformations, inserts a `media_assets` row owned by the caller (`attached_post_id = NULL`), and returns HTTP `201` (`Cache-Control: no-store`) with safe asset metadata (excluding `cloudinaryPublicId`).
- [ ] **AC-2 (Server-Side Anti-Spoofing & Cap Enforcement):** Spoofed files (e.g., HTML, SVG, executable `MZ`/`ELF`, PDF, or ZIP renamed to `.jpg`), declared-vs-detected MIME mismatches, GIF files uploaded with `purpose=AVATAR`, empty files, multi-file requests (`> 1` file), and files exceeding size caps (`> 4 MB` post / `> 2 MB` avatar) are rejected server-side (`400` / `413` / `415`) **before** Cloudinary is ever called.
- [ ] **AC-3 (Auth, CSRF & Redis Upload Rate Limiting):** `POST /api/uploads` rejects cross-origin requests (`403`), unauthenticated requests (`401`), and callers exceeding `RATE_LIMIT_POLICIES.uploads` (`429` with `Retry-After` and `X-RateLimit-*` headers; fail-closed `503` if Redis is unavailable).
- [ ] **AC-4 (Best-Effort Cloudinary Deletion & DB Failure Rollback):** `deleteCloudinaryAsset` / `deleteCloudinaryAssetsBestEffort` sign Cloudinary destroy requests (`invalidate: true`), tolerate transient CDN errors without throwing while logging structured redacted warnings, and automatically clean up newly uploaded Cloudinary assets if `media_assets` DB persistence fails.
- [ ] **AC-5 (`media_assets` Ownership & Anti-Hijacking Helpers):** `verifyOwnedAvatarAsset`, `verifyOwnedPostAssets`, `syncPostMediaAttachments`, and `collectUserMediaPublicIds` enforce ownership (`403` on cross-user attachment), existence (`404`), purpose matching (`400`), single-post exclusivity (`409` on already-attached assets), and `<= 4` ordered image cap (`0..3` safe reordering).
- [ ] **AC-6 (Zero Client Exposure of Cloudinary Credentials):** Cloudinary env config and upload/delete services are strictly server-only (`CLOUDINARY_*` never prefixed with `NEXT_PUBLIC_`), never imported by client components, never echoed in Zod error messages or API error responses, and never bundled into client assets.
- [ ] **AC-7 (Automated Test Coverage):** Unit/security tests (`pnpm test`), lint, typecheck, production build (`atool verify P2-S3`), and live PostgreSQL + Redis integration tests (`pnpm web:test:integration`) covering valid uploads, spoofing rejections, rate limiting, and cross-user asset hijacking all pass cleanly.
