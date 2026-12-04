# Verification Report: FEAT-001 — Stories Data Model, Cloudinary Upload Surface & Core Stories API

## 1. Acceptance Criteria Audit

- [x] **Drizzle schema & SQL migration (`0002_stories_my_day.sql`) enforce CHECK constraints, PKs, FKs, and indexes on fresh & existing databases** — *Evidence:* `packages/db/src/schema/{enums,stories,posts,messaging,notifications,relations,index}.ts`, `packages/db/drizzle/0002_stories_my_day.sql`, `packages/db/drizzle/meta/_journal.json`; verified by `packages/db/src/__tests__/schema.test.ts` (18 tables, 10 enums) and live `migrateDb` execution in `apps/web/src/__tests__/stories.integration.test.ts` (`3/3 passed`, zero `55P04` enum errors).
- [x] **`POST /api/uploads` accepts valid single-file `STORY_IMAGE` uploads (`<= 4 MB`, JPEG/PNG/WebP) and rejects GIFs (`415`), oversized files (`413`), and spoofed magic bytes (`415`)** — *Evidence:* `apps/web/src/lib/media-validation.ts` (`validateImageUpload`), `apps/web/src/lib/cloudinary.ts` (`getUploadPolicyForPurpose` -> `socialbook/stories/<ownerId>`), `apps/web/src/lib/upload-route-handler.ts`, `packages/shared/src/schemas/media.ts`; verified by `apps/web/src/__tests__/media-validation.test.ts`, `packages/shared/src/__tests__/story-schemas.test.ts`, and `apps/web/src/__tests__/uploads.integration.test.ts`.
- [x] **`POST /api/stories` creates image-only stories (rejecting captions/text overlays) and text stories (`1..280` chars across all 3 presets `OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`), and rejects cross-user/already-attached `mediaAssetId`s** — *Evidence:* `packages/shared/src/schemas/story.ts` (`createStorySchema`), `apps/web/src/lib/media-assets.ts` (`verifyOwnedStoryAsset`), `apps/web/src/lib/stories.ts` (`createStory`), `apps/web/src/lib/story-route-handlers.ts`; verified by `story-schemas.test.ts`, `story-route-handlers.test.ts`, and `stories.integration.test.ts`.
- [x] **Concurrent `POST /api/stories` requests strictly enforce max 3 active non-expired stories via transactional `FOR UPDATE` locking (`409 Conflict` on 4th)** — *Evidence:* `apps/web/src/lib/stories.ts` (`SELECT id FROM users WHERE id = :authorId FOR UPDATE` inside `db.transaction`); verified via parallel `Promise.allSettled` burst test in `stories.integration.test.ts` (1 succeeded, 2 rejected with `409 Conflict`).
- [x] **Expired stories (`expires_at <= now()`) are excluded from feed/user/ring/cap checks and return `410 Gone` while retained in PostgreSQL** — *Evidence:* `apps/web/src/lib/stories.ts` (`assertCanViewStory`, `gt(stories.expiresAt, now)` across all active queries), `packages/shared/src/errors.ts` (`AppError.gone`); verified via `t25h` time-injected tests in `stories.integration.test.ts` confirming `410 Gone`, empty feed/ring, and retained DB row.
- [x] **`PRIVATE` stories are strictly inaccessible (`403 Forbidden`) to all other authenticated users including accepted friends, never appear in feeds/user lists/rings, and unauthenticated requests return `401 Unauthorized`** — *Evidence:* `apps/web/src/lib/stories.ts` (`assertCanViewStory` checks `PRIVATE` ownership *before* expiry so expired private stories still return `403`, never leaking `410`), `apps/web/src/lib/story-route-handlers.ts`; verified across accepted friend, follower, stranger, and unauthenticated cases in `stories.integration.test.ts` and `story-route-handlers.test.ts`.
- [x] **`DELETE /api/stories/[id]` enforces author-only ownership (`403` for non-authors), immediately frees an active story slot, detaches linked `messages.story_id`, and triggers best-effort Cloudinary cleanup** — *Evidence:* `apps/web/src/lib/stories.ts` (`deleteStory`), `apps/web/src/app/api/stories/[id]/route.ts`; verified in `stories.integration.test.ts` (non-author `403`, author delete releases slot to create replacement story, `deleteAsset` invoked with `cloudinaryPublicId`).
- [x] **`POST /api/stories/[id]/view` and `GET /api/stories/[id]/views` idempotently track views, update `hasUnseen` / `getStoryRingStatusMap` (`none`/`unseen`/`seen`), and restrict viewer lists to author without leaking emails** — *Evidence:* `apps/web/src/lib/stories.ts` (`recordStoryView`, `listStoryViews`, `getStoryRingStatusMap`); verified in `stories.integration.test.ts` (idempotent repeat views, self-views excluded from viewer count/list, non-author `403`, zero `email` key in viewer DTO, ring transitions `unseen` -> `seen`).
- [x] **Hybrid Account Deletion hard-deletes authored stories, reactions, views, and `STORY_IMAGE` Cloudinary assets while preserving linked chat messages with `story_id = NULL` & `has_story_snapshot = true`** — *Evidence:* `apps/web/src/lib/account-deletion.ts`, `packages/db/src/schema/{stories,messaging}.ts`; verified in `stories.integration.test.ts` and `profiles-account.integration.test.ts`.
- [x] **Automated unit, integration, lint, typecheck, and build suites pass cleanly** — *Evidence:* `atool verify FEAT-001 --json` (`exit_code: 0`) + 3 live PostgreSQL/Redis integration suites (`stories`, `uploads`, `profiles-account`).

## 2. Design Compliance Audit *(UI-scoped specs only; mark N/A if non-UI)*
- **N/A — non-UI:** `FEAT-001` is strictly backend/database/API/upload infrastructure (`workflow.design.enabled: false`). UI components follow in `FEAT-002`–`FEAT-004`.

## 3. Automated Check Results (`atool verify FEAT-001`)
| Check | Command | Status | Notes |
|---|---|---|---|
| Test | `pnpm test` | PASS | `packages/shared` 48/48, `packages/db` 13/13, `apps/realtime` passed, `apps/web` 47/47 files (207/207 tests) in 29.6s |
| Lint | `pnpm lint` | PASS | 0 errors, 0 warnings across all 4 packages (14.9s) |
| Typecheck | `pnpm typecheck` | PASS | 0 errors across all 4 packages (10.9s) |
| Build | `pnpm build` | PASS | `@repo/shared`, `@repo/db`, `@repo/realtime`, and Next.js 16.4.6 Turbopack build succeeded (30.2s); all 6 `/api/stories/*` routes compiled |
| Live DB Integration | `vitest.integration.config.ts` (`stories`, `uploads`, `profiles-account`) | PASS | 3/3 files passed (5 passed, 1 skipped live-Cloudinary optional check) against local PostgreSQL + Redis in 5.0s |

## 4. Remaining Risks & Follow-Ups
- Production Neon PostgreSQL migration (`pnpm db:migrate`) must be applied against Neon before deploying `PHASE-7` code to production (standard release runbook step).

## 5. Developer Sign-Off
- **Confirmed by Developer:** Yes
- **Date:** 2026-12-04
