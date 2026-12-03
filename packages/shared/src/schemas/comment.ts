import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { cursorPaginationSchema, uuidSchema } from './common.js';

const commentContentSchema = z
  .string()
  .trim()
  .min(LIMITS.COMMENT_CONTENT_MIN_LENGTH, 'Comment cannot be empty')
  .max(
    LIMITS.COMMENT_CONTENT_MAX_LENGTH,
    `Comment must be at most ${LIMITS.COMMENT_CONTENT_MAX_LENGTH} characters`,
  );

export const createCommentSchema = z.object({
  content: commentContentSchema,
  parentCommentId: uuidSchema.nullable().optional(),
});

export type CreateCommentInput = z.infer<typeof createCommentSchema>;

export const editCommentSchema = z.object({
  content: commentContentSchema,
});

export type EditCommentInput = z.infer<typeof editCommentSchema>;

export const toggleRepliesDisabledSchema = z.object({
  repliesDisabled: z.boolean(),
});

export type ToggleRepliesDisabledInput = z.infer<typeof toggleRepliesDisabledSchema>;

export const listCommentsQuerySchema = cursorPaginationSchema;

export type ListCommentsQueryInput = z.infer<typeof listCommentsQuerySchema>;
