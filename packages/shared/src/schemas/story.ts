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
