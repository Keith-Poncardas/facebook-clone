import { z } from 'zod';
import { LIMITS, POST_VISIBILITIES } from '../constants.js';
import { hasUniqueValues, uuidSchema } from './common.js';

export const postVisibilitySchema = z.enum(POST_VISIBILITIES);

const postContentSchema = z
  .string()
  .trim()
  .max(
    LIMITS.POST_CONTENT_MAX_LENGTH,
    `Post content must be at most ${LIMITS.POST_CONTENT_MAX_LENGTH} characters`,
  );

const postMediaAssetIdsSchema = z
  .array(uuidSchema)
  .max(LIMITS.POST_MAX_IMAGES, `A post can have at most ${LIMITS.POST_MAX_IMAGES} images`)
  .refine(hasUniqueValues, { message: 'Duplicate media asset IDs are not allowed' });

export const createPostSchema = z
  .object({
    content: postContentSchema.nullable().optional(),
    visibility: postVisibilitySchema.default('PUBLIC'),
    mediaAssetIds: postMediaAssetIdsSchema.default([]),
    sharedPostId: uuidSchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const hasContent = typeof data.content === 'string' && data.content.length > 0;
    const hasMedia = data.mediaAssetIds.length > 0;
    const hasShare = typeof data.sharedPostId === 'string' && data.sharedPostId.length > 0;

    if (!hasContent && !hasMedia && !hasShare) {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message: 'Post must contain text, at least one image, or a shared post',
      });
    }
  });

export type CreatePostInput = z.infer<typeof createPostSchema>;

/**
 * Original-post creation schema used by P3-S2 `POST /api/posts`.
 * Requires non-empty trimmed text and/or 1..4 unique owned `POST_IMAGE` asset IDs.
 * In-app repost / quote-share creation arrives in P3-S3 (`sharePostSchema`).
 */
export const createOriginalPostSchema = z
  .object({
    content: postContentSchema.nullable().optional(),
    visibility: postVisibilitySchema.default('PUBLIC'),
    mediaAssetIds: postMediaAssetIdsSchema.default([]),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasContent = typeof data.content === 'string' && data.content.length > 0;
    const hasMedia = data.mediaAssetIds.length > 0;

    if (!hasContent && !hasMedia) {
      ctx.addIssue({
        code: 'custom',
        path: ['content'],
        message: 'Post must contain text or at least one image',
      });
    }
  });

export type CreateOriginalPostInput = z.infer<typeof createOriginalPostSchema>;

export const profilePostsQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(LIMITS.MAX_PAGE_SIZE, `Limit must be at most ${LIMITS.MAX_PAGE_SIZE}`)
    .default(10),
});

export type ProfilePostsQueryInput = z.infer<typeof profilePostsQuerySchema>;

export const feedQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce
    .number()
    .int('Limit must be an integer')
    .min(1, 'Limit must be at least 1')
    .max(LIMITS.MAX_PAGE_SIZE, `Limit must be at most ${LIMITS.MAX_PAGE_SIZE}`)
    .default(LIMITS.DEFAULT_PAGE_SIZE),
});

export type FeedQueryInput = z.infer<typeof feedQuerySchema>;

export const editPostSchema = z
  .object({
    content: postContentSchema.nullable().optional(),
    visibility: postVisibilitySchema.optional(),
    mediaAssetIds: postMediaAssetIdsSchema.optional(),
  })
  .refine(
    (data) =>
      data.content !== undefined ||
      data.visibility !== undefined ||
      data.mediaAssetIds !== undefined,
    { message: 'At least one post field must be provided for update' },
  );

export type EditPostInput = z.infer<typeof editPostSchema>;

export const sharePostSchema = z.object({
  sharedPostId: uuidSchema,
  content: postContentSchema.nullable().optional(),
  visibility: postVisibilitySchema.default('PUBLIC'),
});

export type SharePostInput = z.infer<typeof sharePostSchema>;

/**
 * Request body schema for `POST /api/posts/[id]/share`.
 * Target post ID comes from the URL path parameter; unknown keys (such as `mediaAssetIds`)
 * are strictly rejected.
 */
export const sharePostBodySchema = z
  .object({
    content: postContentSchema.nullable().optional(),
    visibility: postVisibilitySchema.default('PUBLIC'),
  })
  .strict();

export type SharePostBodyInput = z.infer<typeof sharePostBodySchema>;
