import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { hasUniqueValues, uuidSchema } from './common.js';

/**
 * Strict text-only messaging payload schema.
 * Uses `.strict()` so unexpected attachment/file/image keys are rejected deterministically.
 */
export const sendMessageSchema = z
  .object({
    body: z
      .string()
      .trim()
      .min(LIMITS.MESSAGE_BODY_MIN_LENGTH, 'Message cannot be empty')
      .max(
        LIMITS.MESSAGE_BODY_MAX_LENGTH,
        `Message must be at most ${LIMITS.MESSAGE_BODY_MAX_LENGTH} characters`,
      ),
  })
  .strict();

export type SendMessageInput = z.infer<typeof sendMessageSchema>;

export const createDirectConversationSchema = z.object({
  recipientId: uuidSchema,
});

export type CreateDirectConversationInput = z.infer<typeof createDirectConversationSchema>;

export const groupNameSchema = z
  .string()
  .trim()
  .min(LIMITS.GROUP_CHAT_NAME_MIN_LENGTH, 'Group name is required')
  .max(
    LIMITS.GROUP_CHAT_NAME_MAX_LENGTH,
    `Group name must be at most ${LIMITS.GROUP_CHAT_NAME_MAX_LENGTH} characters`,
  );

/** Creator counts as 1 member, so at most 49 additional members may be supplied (50 total). */
export const createGroupConversationSchema = z.object({
  name: groupNameSchema,
  memberIds: z
    .array(uuidSchema)
    .min(1, 'Select at least one group member')
    .max(
      LIMITS.GROUP_CHAT_MAX_MEMBERS - 1,
      `A group chat can have at most ${LIMITS.GROUP_CHAT_MAX_MEMBERS} total members`,
    )
    .refine(hasUniqueValues, { message: 'Duplicate member IDs are not allowed' }),
});

export type CreateGroupConversationInput = z.infer<typeof createGroupConversationSchema>;

export const renameGroupSchema = z.object({
  name: groupNameSchema,
});

export type RenameGroupInput = z.infer<typeof renameGroupSchema>;

export const addGroupMembersSchema = z.object({
  memberIds: z
    .array(uuidSchema)
    .min(1, 'At least one member ID is required')
    .max(
      LIMITS.GROUP_CHAT_MAX_MEMBERS - 1,
      `Cannot add more than ${LIMITS.GROUP_CHAT_MAX_MEMBERS - 1} members at once`,
    )
    .refine(hasUniqueValues, { message: 'Duplicate member IDs are not allowed' }),
});

export type AddGroupMembersInput = z.infer<typeof addGroupMembersSchema>;
