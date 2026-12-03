import { z } from 'zod';
import { cursorPaginationSchema, uuidSchema } from './common.js';

export const SOCIAL_FRIENDSHIP_STATES = [
  'SELF',
  'NONE',
  'PENDING_OUTGOING',
  'PENDING_INCOMING',
  'FRIENDS',
] as const;
export type SocialFriendshipState = (typeof SOCIAL_FRIENDSHIP_STATES)[number];

export const FRIEND_REQUEST_DIRECTIONS = ['incoming', 'outgoing'] as const;
export type FriendRequestDirection = (typeof FRIEND_REQUEST_DIRECTIONS)[number];

export const socialTargetUserSchema = z.object({
  targetUserId: uuidSchema,
});
export type SocialTargetUserInput = z.infer<typeof socialTargetUserSchema>;

export const friendRequestsQuerySchema = cursorPaginationSchema.extend({
  direction: z.enum(FRIEND_REQUEST_DIRECTIONS).default('incoming'),
});
export type FriendRequestsQueryInput = z.infer<typeof friendRequestsQuerySchema>;

export const viewerRelationshipSchema = z.object({
  targetUserId: uuidSchema,
  friendshipStatus: z.enum(SOCIAL_FRIENDSHIP_STATES),
  isFollowing: z.boolean(),
  isFollowedBy: z.boolean(),
});
export type ViewerRelationshipDTO = z.infer<typeof viewerRelationshipSchema>;
