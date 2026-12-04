import {
  AppError,
  LIMITS,
  type MediaPurpose,
  mediaPurposeSchema,
  mediaUploadMetadataSchema,
  type PostImageMimeType,
} from '@repo/shared';

/**
 * Early multipart Content-Length ceiling safely below Vercel's 4.5 MB serverless body limit.
 */
export const MULTIPART_MAX_CONTENT_LENGTH_BYTES = 4_600_000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const WEBP_VP8_CHUNKS = [
  [0x56, 0x50, 0x38, 0x20], // 'VP8 '
  [0x56, 0x50, 0x38, 0x4c], // 'VP8L'
  [0x56, 0x50, 0x38, 0x58], // 'VP8X'
] as const;

function matchesBytesAt(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (bytes.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Inspects binary magic-byte headers to determine true image MIME type.
 * Returns null for unrecognized or spoofed payloads (HTML, SVG, PDF, PE/ELF, ZIP, etc.).
 */
export function detectImageMimeFromMagicBytes(bytes: Uint8Array): PostImageMimeType | null {
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (matchesBytesAt(bytes, 0, PNG_SIGNATURE)) {
    return 'image/png';
  }

  // GIF: GIF87a or GIF89a
  if (matchesBytesAt(bytes, 0, GIF87A_SIGNATURE) || matchesBytesAt(bytes, 0, GIF89A_SIGNATURE)) {
    return 'image/gif';
  }

  // WebP: RIFF <4-byte size> WEBP (VP8 |VP8L|VP8X)
  if (
    bytes.length >= 16 &&
    matchesBytesAt(bytes, 0, RIFF_SIGNATURE) &&
    matchesBytesAt(bytes, 8, WEBP_SIGNATURE) &&
    WEBP_VP8_CHUNKS.some((chunk) => matchesBytesAt(bytes, 12, chunk))
  ) {
    return 'image/webp';
  }

  return null;
}

function normalizeDeclaredMime(rawMime?: string | null): string | null {
  if (!rawMime) {
    return null;
  }
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!base || base === 'application/octet-stream') {
    return null;
  }
  return base;
}

export interface ValidateImageUploadInput {
  bytes: Uint8Array;
  purpose: unknown;
  declaredMimeType?: string | null;
}

export interface ValidatedImageUpload {
  purpose: MediaPurpose;
  mimeType: PostImageMimeType;
  byteSize: number;
}

/**
 * Server-side validation executed strictly BEFORE invoking Cloudinary.
 * Enforces purpose enum, non-empty payload, purpose byte size caps,
 * magic-byte image signature verification, declared-vs-detected MIME agreement,
 * and avatar no-GIF policy.
 */
export function validateImageUpload(input: ValidateImageUploadInput): ValidatedImageUpload {
  const purposeResult = mediaPurposeSchema.safeParse(input.purpose);
  if (!purposeResult.success) {
    throw AppError.badRequest('Upload purpose must be POST_IMAGE, AVATAR, or STORY_IMAGE.');
  }

  const purpose = purposeResult.data;
  const byteSize = input.bytes.byteLength;

  if (byteSize <= 0) {
    throw AppError.badRequest('Uploaded image file cannot be empty.');
  }

  const maxBytes =
    purpose === 'AVATAR'
      ? LIMITS.AVATAR_IMAGE_MAX_BYTES
      : purpose === 'STORY_IMAGE'
        ? LIMITS.STORY_IMAGE_MAX_BYTES
        : LIMITS.POST_IMAGE_MAX_BYTES;
  if (byteSize > maxBytes) {
    const label =
      purpose === 'AVATAR'
        ? 'Avatar images must be at most 2 MB.'
        : purpose === 'STORY_IMAGE'
          ? 'Story images must be at most 4 MB.'
          : 'Post images must be at most 4 MB.';
    throw AppError.payloadTooLarge(label);
  }

  const detectedMime = detectImageMimeFromMagicBytes(input.bytes);
  if (!detectedMime) {
    throw AppError.unsupportedMediaType(
      'Uploaded file is not a valid JPEG, PNG, WebP, or GIF image.',
    );
  }

  const normalizedDeclared = normalizeDeclaredMime(input.declaredMimeType);
  if (normalizedDeclared && normalizedDeclared !== detectedMime) {
    throw AppError.unsupportedMediaType(
      'Declared file content type does not match actual image contents.',
    );
  }

  if (purpose === 'AVATAR' && detectedMime === 'image/gif') {
    throw AppError.unsupportedMediaType(
      'GIF images are not allowed for profile avatars. Use JPEG, PNG, or WebP.',
    );
  }

  if (purpose === 'STORY_IMAGE' && detectedMime === 'image/gif') {
    throw AppError.unsupportedMediaType(
      'GIF images are not allowed for stories. Use JPEG, PNG, or WebP.',
    );
  }

  const metadataCheck = mediaUploadMetadataSchema.safeParse({
    purpose,
    mimeType: detectedMime,
    byteSize,
  });
  if (!metadataCheck.success) {
    throw AppError.unsupportedMediaType(
      metadataCheck.error.issues[0]?.message ?? 'Invalid image upload metadata.',
    );
  }

  return {
    purpose,
    mimeType: detectedMime,
    byteSize,
  };
}
