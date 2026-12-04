export const APP_NAME = 'SocialBook' as const;

export const NODE_ENV_VALUES = ['development', 'test', 'production'] as const;
export type NodeEnv = (typeof NODE_ENV_VALUES)[number];

/**
 * Authoritative domain limits and validation caps sourced from
 * docs/context/project-context.md Section 4 and docs/database/architecture.md.
 */
export const LIMITS = {
  USERNAME_MIN_LENGTH: 3,
  USERNAME_MAX_LENGTH: 30,
  USERNAME_CHANGE_COOLDOWN_DAYS: 30,
  DISPLAY_NAME_MIN_LENGTH: 1,
  DISPLAY_NAME_MAX_LENGTH: 100,
  BIO_MAX_LENGTH: 500,
  EMAIL_MAX_LENGTH: 255,
  PASSWORD_MIN_LENGTH: 8,
  PASSWORD_MAX_LENGTH: 128,
  POST_CONTENT_MAX_LENGTH: 5_000,
  POST_MAX_IMAGES: 4,
  POST_IMAGE_MAX_BYTES: 4 * 1024 * 1024, // 4,194,304 bytes (4 MB)
  AVATAR_IMAGE_MAX_BYTES: 2 * 1024 * 1024, // 2,097,152 bytes (2 MB)
  STORY_IMAGE_MAX_BYTES: 4 * 1024 * 1024, // 4,194,304 bytes (4 MB)
  STORY_MAX_ACTIVE: 3,
  STORY_TTL_HOURS: 24,
  STORY_TEXT_MIN_LENGTH: 1,
  STORY_TEXT_MAX_LENGTH: 280,
  COMMENT_CONTENT_MIN_LENGTH: 1,
  COMMENT_CONTENT_MAX_LENGTH: 2_000,
  COMMENT_MAX_DEPTH: 3,
  MESSAGE_BODY_MIN_LENGTH: 1,
  MESSAGE_BODY_MAX_LENGTH: 2_000,
  GROUP_CHAT_NAME_MIN_LENGTH: 1,
  GROUP_CHAT_NAME_MAX_LENGTH: 100,
  GROUP_CHAT_MAX_MEMBERS: 50,
  SEARCH_QUERY_MIN_LENGTH: 1,
  SEARCH_QUERY_MAX_LENGTH: 100,
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 50,
  REALTIME_TOKEN_TTL_SECONDS: 60,
} as const;

/** Lowercase URL-safe username regex matching users.username DB CHECK constraint. */
export const USERNAME_REGEX = /^[a-z0-9_]{3,30}$/;

export const POST_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;
export type PostImageMimeType = (typeof POST_IMAGE_MIME_TYPES)[number];

export const AVATAR_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type AvatarImageMimeType = (typeof AVATAR_IMAGE_MIME_TYPES)[number];

export const STORY_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type StoryImageMimeType = (typeof STORY_IMAGE_MIME_TYPES)[number];

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const MEDIA_PURPOSES = ['POST_IMAGE', 'AVATAR', 'STORY_IMAGE'] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

export const STORY_TYPES = ['IMAGE', 'TEXT'] as const;
export type StoryType = (typeof STORY_TYPES)[number];

export const STORY_VISIBILITIES = ['PUBLIC', 'PRIVATE'] as const;
export type StoryVisibility = (typeof STORY_VISIBILITIES)[number];

export const STORY_BACKGROUNDS = ['OCEAN_BLUE', 'SUNSET_CORAL', 'MIDNIGHT_SLATE'] as const;
export type StoryBackground = (typeof STORY_BACKGROUNDS)[number];

export const STORY_RING_STATUSES = ['none', 'unseen', 'seen'] as const;
export type StoryRingStatus = (typeof STORY_RING_STATUSES)[number];

export const POST_VISIBILITIES = ['PUBLIC', 'FRIENDS', 'ONLY_ME'] as const;
export type PostVisibility = (typeof POST_VISIBILITIES)[number];

export const FRIENDSHIP_STATUSES = ['PENDING', 'ACCEPTED'] as const;
export type FriendshipStatus = (typeof FRIENDSHIP_STATUSES)[number];

export const CONVERSATION_TYPES = ['DIRECT', 'GROUP'] as const;
export type ConversationType = (typeof CONVERSATION_TYPES)[number];

export const PARTICIPANT_ROLES = ['MEMBER', 'ADMIN'] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export const NOTIFICATION_TYPES = [
  'POST_LIKE',
  'POST_COMMENT',
  'COMMENT_REPLY',
  'COMMENT_LIKE',
  'POST_SHARE',
  'FRIEND_REQUEST',
  'FRIEND_ACCEPT',
  'NEW_FOLLOWER',
  'STORY_HEART',
  'STORY_REPLY',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
