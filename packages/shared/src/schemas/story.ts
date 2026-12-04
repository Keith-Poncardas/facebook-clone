import { z } from 'zod';
import {
  LIMITS,
  STORY_BACKGROUNDS,
  STORY_TYPES,
  STORY_VISIBILITIES,
} from '../constants.js';
import { uuidSchema } from './common.js';

export const storyTypeSchema = z.enum(STORY_TYPES);
export const storyVisibilitySchema = z.enum(STORY_VISIBILITIES);
export const storyBackgroundSchema = z.enum(STORY_BACKGROUNDS);

const createImageStorySchema = z
  .object({
    type: z.literal('IMAGE'),
    visibility: storyVisibilitySchema.default('PUBLIC'),
    mediaAssetId: uuidSchema,
    textContent: z.undefined().optional(),
    backgroundStyle: z.undefined().optional(),
  })
  .strict();

const createTextStorySchema = z
  .object({
    type: z.literal('TEXT'),
    visibility: storyVisibilitySchema.default('PUBLIC'),
    textContent: z
      .string()
      .trim()
      .min(LIMITS.STORY_TEXT_MIN_LENGTH, 'Story text cannot be empty')
      .max(
        LIMITS.STORY_TEXT_MAX_LENGTH,
        `Story text must be at most ${LIMITS.STORY_TEXT_MAX_LENGTH} characters`,
      ),
    backgroundStyle: storyBackgroundSchema,
    mediaAssetId: z.undefined().optional(),
  })
  .strict();

export const createStorySchema = z.discriminatedUnion('type', [
  createImageStorySchema,
  createTextStorySchema,
]);

export type CreateStoryInput = z.infer<typeof createStorySchema>;

export const storyIdParamSchema = z.object({
  id: uuidSchema,
});

export type StoryIdParamInput = z.infer<typeof storyIdParamSchema>;

export const STORY_REPLY_CLIENT_REQUEST_ID_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export const replyToStorySchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(LIMITS.MESSAGE_BODY_MIN_LENGTH, 'Reply cannot be empty')
      .max(
        LIMITS.MESSAGE_BODY_MAX_LENGTH,
        `Reply must be at most ${LIMITS.MESSAGE_BODY_MAX_LENGTH} characters`,
      ),
    clientRequestId: z
      .string()
      .trim()
      .regex(
        STORY_REPLY_CLIENT_REQUEST_ID_REGEX,
        'clientRequestId must be 1 to 64 alphanumeric, dash, or underscore characters',
      )
      .optional(),
  })
  .strict();

export type ReplyToStoryInput = z.infer<typeof replyToStorySchema>;
