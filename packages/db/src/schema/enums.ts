import { pgEnum } from 'drizzle-orm/pg-core';

export const themePreferenceEnum = pgEnum('theme_preference_enum', [
  'system',
  'light',
  'dark',
]);

export const mediaPurposeEnum = pgEnum('media_purpose_enum', ['POST_IMAGE', 'AVATAR']);

export const postVisibilityEnum = pgEnum('post_visibility_enum', [
  'PUBLIC',
  'FRIENDS',
  'ONLY_ME',
]);

export const friendshipStatusEnum = pgEnum('friendship_status_enum', ['PENDING', 'ACCEPTED']);

export const conversationTypeEnum = pgEnum('conversation_type_enum', ['DIRECT', 'GROUP']);

export const participantRoleEnum = pgEnum('participant_role_enum', ['MEMBER', 'ADMIN']);

export const notificationTypeEnum = pgEnum('notification_type_enum', [
  'POST_LIKE',
  'POST_COMMENT',
  'COMMENT_REPLY',
  'COMMENT_LIKE',
  'POST_SHARE',
  'FRIEND_REQUEST',
  'FRIEND_ACCEPT',
  'NEW_FOLLOWER',
]);
