import { generateUuidV7, getDb, mediaAssets } from '@repo/db';
import { AppError, type MediaPurpose, type PostImageMimeType } from '@repo/shared';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  type CheckRateLimitOptions,
  getRedisClient,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
  type RateLimitRedisEvaluator,
} from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { createRateLimitResponse, handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import {
  type CloudinaryUploadInput,
  type CloudinaryUploadResult,
  deleteCloudinaryAsset,
  uploadImageToCloudinary,
} from './cloudinary';
import { assertSameOrigin } from './csrf';
import { MULTIPART_MAX_CONTENT_LENGTH_BYTES, validateImageUpload } from './media-validation';

export interface PersistedMediaAsset {
  id: string;
  purpose: MediaPurpose;
  secureUrl: string;
  mimeType: PostImageMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
  createdAt: Date;
}

export interface InsertMediaAssetInput {
  ownerId: string;
  purpose: MediaPurpose;
  cloudinaryPublicId: string;
  secureUrl: string;
  mimeType: PostImageMimeType;
  byteSize: number;
  width: number | null;
  height: number | null;
}

export interface UploadRouteHandlerDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (requestHeaders: Headers) => Promise<ActiveSession>;
  getRedis?: () => RateLimitRedisEvaluator;
  rateLimitPolicy?: RateLimitPolicy;
  rateLimitOptions?: CheckRateLimitOptions;
  uploadImage?: (input: CloudinaryUploadInput) => Promise<CloudinaryUploadResult>;
  deleteImage?: (publicId: string) => Promise<{ ok: boolean; reason?: string }>;
  insertMediaAsset?: (input: InsertMediaAssetInput) => Promise<PersistedMediaAsset>;
}

function isFileLike(value: FormDataEntryValue): value is File {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Blob).arrayBuffer === 'function' &&
    typeof (value as Blob).size === 'number'
  );
}

async function defaultInsertMediaAsset(
  input: InsertMediaAssetInput,
): Promise<PersistedMediaAsset> {
  const db = getDb();
  const [inserted] = await db
    .insert(mediaAssets)
    .values({
      id: generateUuidV7(),
      ownerId: input.ownerId,
      purpose: input.purpose,
      attachedPostId: null,
      attachedStoryId: null,
      displayOrder: null,
      cloudinaryPublicId: input.cloudinaryPublicId,
      secureUrl: input.secureUrl,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      width: input.width,
      height: input.height,
    })
    .returning({
      id: mediaAssets.id,
      purpose: mediaAssets.purpose,
      secureUrl: mediaAssets.secureUrl,
      mimeType: mediaAssets.mimeType,
      byteSize: mediaAssets.byteSize,
      width: mediaAssets.width,
      height: mediaAssets.height,
      createdAt: mediaAssets.createdAt,
    });

  if (!inserted) {
    throw new Error('Failed to insert media asset record.');
  }

  return {
    id: inserted.id,
    purpose: inserted.purpose,
    secureUrl: inserted.secureUrl,
    mimeType: inserted.mimeType as PostImageMimeType,
    byteSize: inserted.byteSize,
    width: inserted.width,
    height: inserted.height,
    createdAt: inserted.createdAt,
  };
}

export function createUploadRouteHandler(deps: UploadRouteHandlerDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const resolveRedis = deps.getRedis ?? getRedisClient;
  const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.uploads;
  const uploadImage = deps.uploadImage ?? ((input) => uploadImageToCloudinary(input));
  const deleteImage = deps.deleteImage ?? ((publicId) => deleteCloudinaryAsset(publicId));
  const persistAsset = deps.insertMediaAsset ?? defaultInsertMediaAsset;

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      // 1. CSRF same-origin validation
      checkOrigin(request);

      // 2. Better Auth session verification
      const active = await loadSession(request.headers);

      // 3. Redis sliding-window upload rate limit (fail-closed)
      const rateLimitResult = await checkRateLimit(
        resolveRedis(),
        policy,
        active.user.id,
        deps.rateLimitOptions,
      );
      if (!rateLimitResult.allowed) {
        return createRateLimitResponse(rateLimitResult);
      }

      // 4. Multipart Content-Type & early Vercel-safe Content-Length ceiling check
      const contentType = request.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('multipart/form-data')) {
        throw AppError.unsupportedMediaType('Request must use multipart/form-data.');
      }

      const rawContentLength = request.headers.get('content-length');
      if (rawContentLength) {
        const parsedLength = Number(rawContentLength);
        if (Number.isFinite(parsedLength) && parsedLength > MULTIPART_MAX_CONTENT_LENGTH_BYTES) {
          throw AppError.payloadTooLarge('Upload request exceeds the maximum allowed payload size.');
        }
      }

      // 5. Parse FormData and enforce strict single-file upload contract (ADR-006)
      let formData: FormData;
      try {
        formData = await request.formData();
      } catch {
        throw AppError.badRequest('Invalid multipart/form-data upload payload.');
      }

      const allFileEntries: File[] = [];
      for (const [, value] of formData.entries()) {
        if (isFileLike(value)) {
          allFileEntries.push(value);
        }
      }

      const namedFiles = formData.getAll('file').filter(isFileLike);
      if (namedFiles.length === 0) {
        throw AppError.badRequest('Exactly one image file must be provided in the "file" field.');
      }
      if (namedFiles.length > 1 || allFileEntries.length > 1) {
        throw AppError.badRequest(
          'Only one image file may be uploaded per request. Upload multiple images sequentially.',
        );
      }

      const file = namedFiles[0]!;
      const rawPurpose = formData.get('purpose');
      if (typeof rawPurpose !== 'string') {
        throw AppError.badRequest('Upload purpose must be either POST_IMAGE or AVATAR.');
      }

      // 6. Server-side magic-byte, MIME, and purpose size validation BEFORE calling Cloudinary
      const bytes = new Uint8Array(await file.arrayBuffer());
      const validated = validateImageUpload({
        bytes,
        purpose: rawPurpose,
        declaredMimeType: file.type,
      });

      // 7. Signed server-side Cloudinary upload
      const uploaded = await uploadImage({
        bytes,
        mimeType: validated.mimeType,
        purpose: validated.purpose,
        ownerId: active.user.id,
      });

      // 8. Persist media_assets ownership row; clean up Cloudinary asset best-effort on DB failure
      let asset: PersistedMediaAsset;
      try {
        asset = await persistAsset({
          ownerId: active.user.id,
          purpose: validated.purpose,
          cloudinaryPublicId: uploaded.cloudinaryPublicId,
          secureUrl: uploaded.secureUrl,
          mimeType: validated.mimeType,
          byteSize: validated.byteSize,
          width: uploaded.width,
          height: uploaded.height,
        });
      } catch (dbError) {
        await deleteImage(uploaded.cloudinaryPublicId);
        throw dbError;
      }

      // 9. Return safe asset metadata (never exposing internal cloudinaryPublicId)
      return NextResponse.json(
        {
          asset: {
            id: asset.id,
            purpose: asset.purpose,
            secureUrl: asset.secureUrl,
            mimeType: asset.mimeType,
            byteSize: asset.byteSize,
            width: asset.width,
            height: asset.height,
            createdAt: asset.createdAt.toISOString(),
          },
        },
        {
          status: 201,
          headers: {
            'Cache-Control': 'no-store',
            ...buildRateLimitHeaders(rateLimitResult),
          },
        },
      );
    } catch (error) {
      return handleApiError(error, { route: '/api/uploads', method: 'POST' });
    }
  };
}
