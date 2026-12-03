# Implementation Tasks: P2-S3 — Server-Validated Cloudinary Upload Pipeline (`media_assets`)

- [x] Task 1: Implement server-only Cloudinary environment validation (`apps/web/src/lib/cloudinary-env.ts`) and pure magic-byte, MIME anti-spoofing, and byte-size cap validation (`apps/web/src/lib/media-validation.ts`).
- [x] Task 2: Implement server-only Cloudinary signed upload and best-effort asset deletion service (`apps/web/src/lib/cloudinary.ts`) with EXIF-stripping / dimension-bounding transformations and redacted structured logging.
- [x] Task 3: Implement reusable `media_assets` ownership, avatar verification, transactional post-attachment/reordering, and user asset collection helpers (`apps/web/src/lib/media-assets.ts`).
- [x] Task 4: Implement authenticated single-file `POST /api/uploads` route handler (`apps/web/src/lib/upload-route-handler.ts` and `apps/web/src/app/api/uploads/route.ts`) with CSRF validation, session guard, Redis rate limiting, validation, Cloudinary upload, PostgreSQL persistence, and DB-failure rollback cleanup.
- [x] Task 5: Add unit and security tests covering magic-byte spoofing, GIF avatars, exact size caps, Cloudinary signing/deletion/client-isolation, and `POST /api/uploads` (`media-validation.test.ts`, `cloudinary.test.ts`, `upload-route.test.ts`).
- [x] Task 6: Add live PostgreSQL + Redis integration tests (`apps/web/src/__tests__/uploads.integration.test.ts`) verifying real `media_assets` persistence, live Redis upload throttling, cross-user asset hijacking (`403`), already-attached conflicts (`409`), and transactional post-image reordering/deletion.
- [x] Task 7: Run `atool verify P2-S3 --json` and `pnpm web:test:integration` and resolve any lint, typecheck, build, or test issues.
