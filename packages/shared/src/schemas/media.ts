import { z } from 'zod';
import {
  AVATAR_IMAGE_MIME_TYPES,
  LIMITS,
  MEDIA_PURPOSES,
  POST_IMAGE_MIME_TYPES,
  STORY_IMAGE_MIME_TYPES,
} from '../constants.js';

export const mediaPurposeSchema = z.enum(MEDIA_PURPOSES);

const postImageMetadataSchema = z.object({
  purpose: z.literal('POST_IMAGE'),
  mimeType: z.enum(POST_IMAGE_MIME_TYPES, {
    message: 'Post images must be JPEG, PNG, WebP, or GIF',
  }),
  byteSize: z
    .number()
    .int('File size must be an integer byte count')
    .min(1, 'File cannot be empty')
    .max(
      LIMITS.POST_IMAGE_MAX_BYTES,
      `Post image must be at most ${LIMITS.POST_IMAGE_MAX_BYTES} bytes (4 MB)`,
    ),
});

const avatarImageMetadataSchema = z.object({
  purpose: z.literal('AVATAR'),
  mimeType: z.enum(AVATAR_IMAGE_MIME_TYPES, {
    message: 'Avatar images must be JPEG, PNG, or WebP (GIF is not allowed)',
  }),
  byteSize: z
    .number()
    .int('File size must be an integer byte count')
    .min(1, 'File cannot be empty')
    .max(
      LIMITS.AVATAR_IMAGE_MAX_BYTES,
      `Avatar image must be at most ${LIMITS.AVATAR_IMAGE_MAX_BYTES} bytes (2 MB)`,
    ),
});

const storyImageMetadataSchema = z.object({
  purpose: z.literal('STORY_IMAGE'),
  mimeType: z.enum(STORY_IMAGE_MIME_TYPES, {
    message: 'Story images must be JPEG, PNG, or WebP (GIF is not allowed)',
  }),
  byteSize: z
    .number()
    .int('File size must be an integer byte count')
    .min(1, 'File cannot be empty')
    .max(
      LIMITS.STORY_IMAGE_MAX_BYTES,
      `Story image must be at most ${LIMITS.STORY_IMAGE_MAX_BYTES} bytes (4 MB)`,
    ),
});

export const mediaUploadMetadataSchema = z.discriminatedUnion('purpose', [
  postImageMetadataSchema,
  avatarImageMetadataSchema,
  storyImageMetadataSchema,
]);

export type MediaUploadMetadataInput = z.infer<typeof mediaUploadMetadataSchema>;
