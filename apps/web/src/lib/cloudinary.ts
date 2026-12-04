import { createHash } from 'node:crypto';
import { generateUuidV7 } from '@repo/db';
import { AppError, type MediaPurpose, type PostImageMimeType } from '@repo/shared';
import { createLogger, type Logger } from '@repo/shared/server';
import {
  assertCloudinaryServerRuntime,
  type CloudinaryEnv,
  getCloudinaryEnv,
  isCloudinaryConfigured,
} from './cloudinary-env';

const CLOUDINARY_API_BASE = 'https://api.cloudinary.com/v1_1';
const UPLOAD_TIMEOUT_MS = 15_000;
const DESTROY_TIMEOUT_MS = 10_000;

const MIME_TO_EXT: Record<PostImageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export interface CloudinaryUploadInput {
  bytes: Uint8Array;
  mimeType: PostImageMimeType;
  purpose: MediaPurpose;
  ownerId: string;
}

export interface CloudinaryUploadResult {
  cloudinaryPublicId: string;
  secureUrl: string;
  width: number | null;
  height: number | null;
  bytes: number;
  format: string | null;
}

export interface CloudinaryServiceOptions {
  env?: CloudinaryEnv;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  now?: () => number;
  generateId?: () => string;
}

export interface CloudinaryDeleteFailure {
  publicId: string;
  reason: string;
}

export interface CloudinaryBatchDeleteResult {
  deleted: string[];
  failed: CloudinaryDeleteFailure[];
}

/**
 * Generates a Cloudinary API SHA-1 signature over alphabetically sorted signed parameters.
 * Excludes empty/undefined parameters per Cloudinary signed REST API specification.
 */
export function buildCloudinarySignature(
  params: Record<string, string | number | boolean | undefined>,
  apiSecret: string,
): string {
  assertCloudinaryServerRuntime();

  const serialized = Object.entries(params)
    .filter(([, value]) => value !== undefined && String(value).length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('&');

  return createHash('sha1').update(`${serialized}${apiSecret}`).digest('hex');
}

function getUploadPolicyForPurpose(purpose: MediaPurpose, ownerId: string): {
  folder: string;
  allowedFormats: string;
  transformation: string;
} {
  const safeOwnerSegment = ownerId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (purpose === 'AVATAR') {
    return {
      folder: `socialbook/avatars/${safeOwnerSegment}`,
      allowedFormats: 'jpg,png,webp',
      transformation: 'c_limit,w_512,h_512,q_auto:good',
    };
  }

  if (purpose === 'STORY_IMAGE') {
    return {
      folder: `socialbook/stories/${safeOwnerSegment}`,
      allowedFormats: 'jpg,png,webp',
      transformation: 'c_limit,w_1440,h_2560,q_auto:good',
    };
  }

  return {
    folder: `socialbook/posts/${safeOwnerSegment}`,
    allowedFormats: 'jpg,png,webp,gif',
    transformation: 'c_limit,w_2048,h_2048,q_auto:good',
  };
}

function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Uploads pre-validated image bytes to Cloudinary using a server-side signed request
 * with EXIF-stripping / dimension-bounding transformations and UUIDv7 public IDs.
 */
export async function uploadImageToCloudinary(
  input: CloudinaryUploadInput,
  options: CloudinaryServiceOptions = {},
): Promise<CloudinaryUploadResult> {
  assertCloudinaryServerRuntime();

  const logger = options.logger ?? createLogger('cloudinary');
  const fetchImpl = options.fetchImpl ?? fetch;
  const nowMs = (options.now ?? Date.now)();
  const env = options.env ?? getCloudinaryEnv();

  const timestamp = Math.floor(nowMs / 1000);
  const publicId = (options.generateId ?? generateUuidV7)();
  const policy = getUploadPolicyForPurpose(input.purpose, input.ownerId);

  const signedParams = {
    allowed_formats: policy.allowedFormats,
    folder: policy.folder,
    overwrite: 'false',
    public_id: publicId,
    timestamp: String(timestamp),
    transformation: policy.transformation,
    unique_filename: 'false',
  };

  const signature = buildCloudinarySignature(signedParams, env.CLOUDINARY_API_SECRET);

  const formData = new FormData();
  // Copy into a standalone ArrayBuffer so Blob accepts Uint8Array cleanly across strict TS lib versions
  const copy = new Uint8Array(input.bytes.byteLength);
  copy.set(input.bytes);
  const ext = MIME_TO_EXT[input.mimeType];
  formData.append('file', new Blob([copy.buffer], { type: input.mimeType }), `upload.${ext}`);
  formData.append('api_key', env.CLOUDINARY_API_KEY);
  formData.append('signature', signature);

  for (const [key, value] of Object.entries(signedParams)) {
    formData.append(key, value);
  }

  const endpoint = `${CLOUDINARY_API_BASE}/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/image/upload`;

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    logger.error('Cloudinary upload request failed', {
      purpose: input.purpose,
      error,
    });
    throw AppError.serviceUnavailable(
      'Image storage service is temporarily unavailable. Please try again.',
    );
  }

  if (!response.ok) {
    logger.error('Cloudinary upload returned non-2xx status', {
      status: response.status,
      purpose: input.purpose,
    });
    throw AppError.serviceUnavailable(
      'Image upload could not be processed right now. Please try again.',
    );
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch (error) {
    logger.error('Cloudinary upload returned invalid JSON', { error });
    throw AppError.serviceUnavailable('Image upload returned an invalid upstream response.');
  }

  const cloudinaryPublicId =
    typeof payload.public_id === 'string' && payload.public_id.trim().length > 0
      ? payload.public_id.trim()
      : null;
  const secureUrl = isSafeHttpsUrl(payload.secure_url) ? payload.secure_url : null;

  if (!cloudinaryPublicId || !secureUrl) {
    logger.error('Cloudinary upload response missing required asset fields', {
      hasPublicId: Boolean(cloudinaryPublicId),
      hasSecureUrl: Boolean(secureUrl),
    });
    throw AppError.serviceUnavailable('Image upload returned incomplete asset metadata.');
  }

  const width = typeof payload.width === 'number' && Number.isInteger(payload.width) ? payload.width : null;
  const height =
    typeof payload.height === 'number' && Number.isInteger(payload.height) ? payload.height : null;
  const bytes =
    typeof payload.bytes === 'number' && Number.isInteger(payload.bytes) && payload.bytes > 0
      ? payload.bytes
      : input.bytes.byteLength;
  const format = typeof payload.format === 'string' ? payload.format : null;

  return {
    cloudinaryPublicId,
    secureUrl,
    width,
    height,
    bytes,
    format,
  };
}

/**
 * Best-effort single Cloudinary asset deletion (`invalidate: true`).
 * Never throws so post-commit DB operations and account deletion are never blocked by transient CDN issues.
 */
export async function deleteCloudinaryAsset(
  publicId: string,
  options: CloudinaryServiceOptions = {},
): Promise<{ ok: boolean; reason?: string }> {
  assertCloudinaryServerRuntime();

  const logger = options.logger ?? createLogger('cloudinary');
  const trimmedId = publicId.trim();
  if (!trimmedId) {
    return { ok: true };
  }

  let env: CloudinaryEnv;
  if (options.env) {
    env = options.env;
  } else if (isCloudinaryConfigured()) {
    env = getCloudinaryEnv();
  } else {
    logger.warn('Skipping best-effort Cloudinary deletion because credentials are not configured', {
      publicId: trimmedId,
    });
    return { ok: false, reason: 'Cloudinary credentials not configured' };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timestamp = Math.floor((options.now ?? Date.now)() / 1000);
  const signedParams = {
    invalidate: 'true',
    public_id: trimmedId,
    timestamp: String(timestamp),
  };
  const signature = buildCloudinarySignature(signedParams, env.CLOUDINARY_API_SECRET);

  const body = new URLSearchParams({
    ...signedParams,
    api_key: env.CLOUDINARY_API_KEY,
    signature,
  });

  const endpoint = `${CLOUDINARY_API_BASE}/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/image/destroy`;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(DESTROY_TIMEOUT_MS),
    });

    if (!response.ok) {
      logger.warn('Best-effort Cloudinary asset deletion failed with HTTP error', {
        publicId: trimmedId,
        status: response.status,
      });
      return { ok: false, reason: `HTTP ${response.status}` };
    }

    const payload = (await response.json()) as { result?: unknown };
    if (payload.result === 'ok' || payload.result === 'not found') {
      return { ok: true };
    }

    const reason = typeof payload.result === 'string' ? payload.result : 'unexpected_result';
    logger.warn('Best-effort Cloudinary asset deletion returned unexpected result', {
      publicId: trimmedId,
      result: reason,
    });
    return { ok: false, reason };
  } catch (error) {
    logger.warn('Best-effort Cloudinary asset deletion encountered network error', {
      publicId: trimmedId,
      error,
    });
    return { ok: false, reason: 'network_error' };
  }
}

/**
 * Deletes multiple Cloudinary assets concurrently on a best-effort basis without throwing.
 */
export async function deleteCloudinaryAssetsBestEffort(
  publicIds: readonly string[],
  options: CloudinaryServiceOptions = {},
): Promise<CloudinaryBatchDeleteResult> {
  const uniqueIds = Array.from(
    new Set(publicIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  );
  const deleted: string[] = [];
  const failed: CloudinaryDeleteFailure[] = [];

  if (uniqueIds.length === 0) {
    return { deleted, failed };
  }

  const results = await Promise.all(
    uniqueIds.map(async (publicId) => ({
      publicId,
      outcome: await deleteCloudinaryAsset(publicId, options),
    })),
  );

  for (const { publicId, outcome } of results) {
    if (outcome.ok) {
      deleted.push(publicId);
    } else {
      failed.push({ publicId, reason: outcome.reason ?? 'unknown_error' });
    }
  }

  return { deleted, failed };
}
