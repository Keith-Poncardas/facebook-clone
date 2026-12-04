/**
 * Canonical Redis Pub/Sub channels, ephemeral key builders, TTLs, and Socket.IO room keys
 * matching docs/database/architecture.md Section 2.7.
 */
export const REDIS_CHANNELS = {
  MESSAGE: 'rt:events:message',
  READ: 'rt:events:read',
  NOTIFICATION: 'rt:events:notification',
  CONTROL_EVICT: 'rt:control:evict',
  CONTROL_DISCONNECT: 'rt:control:disconnect',
} as const;

export type RedisChannel = (typeof REDIS_CHANNELS)[keyof typeof REDIS_CHANNELS];

export const REDIS_TTLS = {
  PRESENCE_SECONDS: 60,
  UNREAD_NOTIF_SECONDS: 300,
  PROFILE_CACHE_SECONDS: 60,
  STORY_REPLY_IDEM_SECONDS: 120,
} as const;

function sanitizeKeySegment(value: string): string {
  return encodeURIComponent(value.trim());
}

export const REDIS_KEYS = {
  presenceUser: (userId: string) => `presence:user:${sanitizeKeySegment(userId)}`,
  rateLimit: (scope: string, identifier: string) =>
    `rl:${sanitizeKeySegment(scope)}:${sanitizeKeySegment(identifier)}`,
  unreadNotifications: (userId: string) =>
    `cache:unread:notif:${sanitizeKeySegment(userId)}`,
  profileCache: (username: string) =>
    `cache:profile:${sanitizeKeySegment(username.toLowerCase())}`,
  betterAuthSession: (token: string) => `ba:session:${sanitizeKeySegment(token)}`,
  storyReplyIdempotency: (userId: string, storyId: string, clientRequestId: string) =>
    `story:reply:idem:${sanitizeKeySegment(userId)}:${sanitizeKeySegment(storyId)}:${sanitizeKeySegment(clientRequestId)}`,
} as const;

export const SOCKET_ROOMS = {
  conversation: (conversationId: string) => `conv:${conversationId}`,
  user: (userId: string) => `user:${userId}`,
  presence: (userId: string) => `presence:${userId}`,
} as const;
