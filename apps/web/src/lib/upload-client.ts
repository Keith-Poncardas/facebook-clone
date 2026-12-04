import {
  LIMITS,
  POST_IMAGE_MIME_TYPES,
  type PostImageMimeType,
  STORY_IMAGE_MIME_TYPES,
  type StoryImageMimeType,
} from '@repo/shared';

export interface UploadedPostImage {
  id: string;
  secureUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
}

const ALLOWED_POST_IMAGE_MIMES = new Set<string>(POST_IMAGE_MIME_TYPES);
const ALLOWED_STORY_IMAGE_MIMES = new Set<string>(STORY_IMAGE_MIME_TYPES);

export function validatePostImageFileClient(file: File): string | null {
  if (!ALLOWED_POST_IMAGE_MIMES.has(file.type)) {
    return `"${file.name}" is not a supported image format (JPEG, PNG, WebP, or GIF only).`;
  }
  if (file.size <= 0) {
    return `"${file.name}" is empty.`;
  }
  if (file.size > LIMITS.POST_IMAGE_MAX_BYTES) {
    return `"${file.name}" exceeds the 4 MB post image limit.`;
  }
  return null;
}

export function validateStoryImageFileClient(file: File): string | null {
  if (!ALLOWED_STORY_IMAGE_MIMES.has(file.type)) {
    return `"${file.name}" is not a supported story image format (JPEG, PNG, or WebP only; GIFs are not supported).`;
  }
  if (file.size <= 0) {
    return `"${file.name}" is empty.`;
  }
  if (file.size > LIMITS.STORY_IMAGE_MAX_BYTES) {
    return `"${file.name}" exceeds the 4 MB story image limit.`;
  }
  return null;
}

/**
 * Uploads a single story image via `POST /api/uploads` (`purpose: 'STORY_IMAGE'`),
 * enforcing JPEG/PNG/WebP only (no GIF) and staying under Vercel's 4.5 MB payload cap (ADR-006).
 */
export async function uploadStoryImage(
  file: File,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadedPostImage> {
  const validationError = validateStoryImageFileClient(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('purpose', 'STORY_IMAGE');

  const response = await fetchImpl('/api/uploads', {
    method: 'POST',
    body: formData,
  });

  const payload = (await response.json().catch(() => null)) as {
    asset?: {
      id: string;
      secureUrl: string;
      mimeType: StoryImageMimeType;
      width: number | null;
      height: number | null;
    };
    error?: { message?: string };
  } | null;

  if (!response.ok || !payload?.asset) {
    throw new Error(
      payload?.error?.message ?? `Failed to upload "${file.name}". Please try again.`,
    );
  }

  return {
    id: payload.asset.id,
    secureUrl: payload.asset.secureUrl,
    mimeType: payload.asset.mimeType,
    width: payload.asset.width,
    height: payload.asset.height,
  };
}

/**
 * Uploads a single post image via `POST /api/uploads` (`purpose: 'POST_IMAGE'`),
 * keeping every HTTP request safely below Vercel's 4.5 MB payload limit (ADR-006).
 */
export async function uploadSinglePostImage(
  file: File,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadedPostImage> {
  const validationError = validatePostImageFileClient(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('purpose', 'POST_IMAGE');

  const response = await fetchImpl('/api/uploads', {
    method: 'POST',
    body: formData,
  });

  const payload = (await response.json().catch(() => null)) as {
    asset?: {
      id: string;
      secureUrl: string;
      mimeType: PostImageMimeType;
      width: number | null;
      height: number | null;
    };
    error?: { message?: string };
  } | null;

  if (!response.ok || !payload?.asset) {
    throw new Error(
      payload?.error?.message ?? `Failed to upload "${file.name}". Please try again.`,
    );
  }

  return {
    id: payload.asset.id,
    secureUrl: payload.asset.secureUrl,
    mimeType: payload.asset.mimeType,
    width: payload.asset.width,
    height: payload.asset.height,
  };
}

/**
 * Sequentially uploads selected post images one file per request so multi-image posts
 * stay well under serverless body caps while reporting incremental progress.
 */
export async function uploadPostImagesSequentially(
  files: readonly File[],
  options: {
    currentCount: number;
    onUploaded?: (image: UploadedPostImage) => void;
    fetchImpl?: typeof fetch;
  },
): Promise<{ uploaded: UploadedPostImage[]; errors: string[] }> {
  const remainingSlots = Math.max(0, LIMITS.POST_MAX_IMAGES - options.currentCount);
  const errors: string[] = [];
  const uploaded: UploadedPostImage[] = [];

  if (remainingSlots === 0) {
    errors.push(`A post can include at most ${LIMITS.POST_MAX_IMAGES} images.`);
    return { uploaded, errors };
  }

  const toProcess = files.slice(0, remainingSlots);
  if (files.length > remainingSlots) {
    errors.push(
      `Only ${remainingSlots} more ${remainingSlots === 1 ? 'image' : 'images'} can be attached (maximum ${LIMITS.POST_MAX_IMAGES}).`,
    );
  }

  for (const file of toProcess) {
    try {
      const result = await uploadSinglePostImage(file, options.fetchImpl);
      uploaded.push(result);
      options.onUploaded?.(result);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `Failed to upload "${file.name}".`);
    }
  }

  return { uploaded, errors };
}
