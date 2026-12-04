import { z } from 'zod';
import {
  LIMITS,
  NOTIFICATION_TYPES,
  STORY_BACKGROUNDS,
  STORY_TYPES,
} from './constants.js';
import { REDIS_CHANNELS } from './redis-keys.js';

const uuidStr = z.string().uuid();
const isoDateTimeStr = z.string().datetime({ offset: true });

export const REALTIME_LIMITS = {
  PRESENCE_QUERY_MAX_USERS: 100,
  PRESENCE_WATCH_MAX_USERS: 200,
  MAX_HTTP_BUFFER_BYTES: 16 * 1024,
  HEARTBEAT_INTERVAL_MS: 25_000,
} as const;

export const SOCKET_EVENTS = {
  // Client -> Server
  CONVERSATION_JOIN: 'conversation:join',
  CONVERSATION_LEAVE: 'conversation:leave',
  TYPING_START: 'typing:start',
  TYPING_STOP: 'typing:stop',
  PRESENCE_HEARTBEAT: 'presence:heartbeat',
  PRESENCE_QUERY: 'presence:query',
  PRESENCE_SUBSCRIBE: 'presence:subscribe',
  PRESENCE_UNSUBSCRIBE: 'presence:unsubscribe',

  // Server -> Client
  MESSAGE_NEW: 'message:new',
  MESSAGE_UNREAD: 'message:unread',
  CONVERSATION_READ: 'conversation:read',
  NOTIFICATION_NEW: 'notification:new',
  CONVERSATION_EVICTED: 'conversation:evicted',
  REALTIME_DISCONNECTED: 'realtime:disconnected',
  TYPING_UPDATE: 'typing:update',
  PRESENCE_UPDATE: 'presence:update',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];

export const messageStorySnapshotStatusSchema = z.enum([
  'available',
  'expired',
  'unavailable',
]);

export type MessageStorySnapshotStatus = z.infer<typeof messageStorySnapshotStatusSchema>;

export const messageStorySnapshotSchema = z.object({
  status: messageStorySnapshotStatusSchema,
  storyId: uuidStr.nullable(),
  authorId: uuidStr.nullable(),
  authorName: z.string().max(LIMITS.DISPLAY_NAME_MAX_LENGTH).nullable(),
  authorUsername: z.string().max(LIMITS.USERNAME_MAX_LENGTH).nullable(),
  type: z.enum(STORY_TYPES).nullable(),
  imageUrl: z.string().nullable(),
  textContent: z.string().max(LIMITS.STORY_TEXT_MAX_LENGTH).nullable(),
  backgroundStyle: z.enum(STORY_BACKGROUNDS).nullable(),
  expiresAt: isoDateTimeStr.nullable(),
});

export type MessageStorySnapshotDto = z.infer<typeof messageStorySnapshotSchema>;

export const realtimeMessagePayloadSchema = z.object({
  id: uuidStr,
  conversationId: uuidStr,
  senderId: uuidStr.nullable(),
  senderName: z.string().max(LIMITS.DISPLAY_NAME_MAX_LENGTH).nullable(),
  senderUsername: z.string().max(LIMITS.USERNAME_MAX_LENGTH).nullable(),
  senderImage: z.string().nullable(),
  body: z.string().min(LIMITS.MESSAGE_BODY_MIN_LENGTH).max(LIMITS.MESSAGE_BODY_MAX_LENGTH),
  hasStorySnapshot: z.boolean().optional(),
  storySnapshot: messageStorySnapshotSchema.nullable().optional(),
  createdAt: isoDateTimeStr,
});

export type RealtimeMessagePayload = z.infer<typeof realtimeMessagePayloadSchema>;

export const realtimeMessageEventSchema = z.object({
  conversationId: uuidStr,
  recipientUserIds: z.array(uuidStr).min(1).max(LIMITS.GROUP_CHAT_MAX_MEMBERS),
  message: realtimeMessagePayloadSchema,
});

export type RealtimeMessageEvent = z.infer<typeof realtimeMessageEventSchema>;

export const realtimeMessageUnreadEventSchema = z.object({
  conversationId: uuidStr,
  messageId: uuidStr,
  senderId: uuidStr.nullable(),
  senderName: z.string().max(LIMITS.DISPLAY_NAME_MAX_LENGTH).nullable().optional(),
  senderUsername: z.string().max(LIMITS.USERNAME_MAX_LENGTH).nullable().optional(),
  senderImage: z.string().nullable().optional(),
  body: z
    .string()
    .min(LIMITS.MESSAGE_BODY_MIN_LENGTH)
    .max(LIMITS.MESSAGE_BODY_MAX_LENGTH)
    .optional(),
  hasStorySnapshot: z.boolean().optional(),
  storySnapshot: messageStorySnapshotSchema.nullable().optional(),
  createdAt: isoDateTimeStr,
});

export type RealtimeMessageUnreadEvent = z.infer<typeof realtimeMessageUnreadEventSchema>;

export const realtimeConversationReadEventSchema = z.object({
  conversationId: uuidStr,
  userId: uuidStr,
  lastReadAt: isoDateTimeStr,
});

export type RealtimeConversationReadEvent = z.infer<typeof realtimeConversationReadEventSchema>;

export const realtimeNotificationPayloadSchema = z.object({
  id: uuidStr,
  recipientId: uuidStr,
  actorId: uuidStr,
  actorName: z.string().max(LIMITS.DISPLAY_NAME_MAX_LENGTH).optional(),
  actorUsername: z.string().max(LIMITS.USERNAME_MAX_LENGTH).optional(),
  actorImage: z.string().nullable().optional(),
  type: z.enum(NOTIFICATION_TYPES),
  postId: uuidStr.nullable(),
  commentId: uuidStr.nullable(),
  storyId: uuidStr.nullable().optional(),
  conversationId: uuidStr.nullable().optional(),
  postExcerpt: z.string().max(160).nullable().optional(),
  commentExcerpt: z.string().max(160).nullable().optional(),
  storyExcerpt: z.string().max(160).nullable().optional(),
  isRead: z.boolean(),
  createdAt: isoDateTimeStr,
});

export type RealtimeNotificationPayload = z.infer<typeof realtimeNotificationPayloadSchema>;

export const realtimeNotificationEventSchema = z.object({
  recipientId: uuidStr,
  notification: realtimeNotificationPayloadSchema,
  unreadCount: z.number().int().min(0).optional(),
});

export type RealtimeNotificationEvent = z.infer<typeof realtimeNotificationEventSchema>;

export const realtimeEvictEventSchema = z.object({
  userId: uuidStr,
  conversationId: uuidStr,
  reason: z.enum(['removed', 'left', 'deleted']),
});

export type RealtimeEvictEvent = z.infer<typeof realtimeEvictEventSchema>;

export const realtimeDisconnectReasonSchema = z.enum(['account_deleted', 'session_revoked']);
export type RealtimeDisconnectReason = z.infer<typeof realtimeDisconnectReasonSchema>;

export const realtimeDisconnectEventSchema = z.object({
  userId: uuidStr,
  reason: realtimeDisconnectReasonSchema,
  sessionId: uuidStr.optional(),
});

export type RealtimeDisconnectEvent = z.infer<typeof realtimeDisconnectEventSchema>;

export const realtimeDisconnectedEventSchema = z.object({
  reason: realtimeDisconnectReasonSchema,
});

export type RealtimeDisconnectedEvent = z.infer<typeof realtimeDisconnectedEventSchema>;

export const typingIndicatorEventSchema = z.object({
  conversationId: uuidStr,
  userId: uuidStr,
  isTyping: z.boolean(),
});

export type TypingIndicatorEvent = z.infer<typeof typingIndicatorEventSchema>;

export const presenceStatusSchema = z.enum(['online', 'offline']);
export type PresenceStatus = z.infer<typeof presenceStatusSchema>;

export const presenceStatusEventSchema = z.object({
  userId: uuidStr,
  status: presenceStatusSchema,
  lastSeenAt: isoDateTimeStr.optional(),
});

export type PresenceStatusEvent = z.infer<typeof presenceStatusEventSchema>;

export const conversationRoomActionSchema = z
  .object({
    conversationId: uuidStr,
  })
  .strict();

export type ConversationRoomActionPayload = z.infer<typeof conversationRoomActionSchema>;

export const typingClientEventSchema = z
  .object({
    conversationId: uuidStr,
  })
  .strict();

export type TypingClientEventPayload = z.infer<typeof typingClientEventSchema>;

export const presenceQuerySchema = z
  .object({
    userIds: z
      .array(uuidStr)
      .min(1)
      .max(REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS),
  })
  .strict();

export type PresenceQueryPayload = z.infer<typeof presenceQuerySchema>;

export const presenceSubscriptionSchema = z
  .object({
    userIds: z
      .array(uuidStr)
      .min(1)
      .max(REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS),
  })
  .strict();

export type PresenceSubscriptionPayload = z.infer<typeof presenceSubscriptionSchema>;

export type SocketAckErrorCode =
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'LIMIT_EXCEEDED'
  | 'INTERNAL_ERROR';

export interface SocketErrorAck {
  ok: false;
  code: SocketAckErrorCode;
  message: string;
}

export type ConversationRoomAck =
  | { ok: true; conversationId: string }
  | SocketErrorAck;

export type PresenceHeartbeatAck =
  | { ok: true; ttlSeconds: number }
  | SocketErrorAck;

export type PresenceQueryAck =
  | { ok: true; statuses: Record<string, PresenceStatus> }
  | SocketErrorAck;

export type PresenceSubscriptionAck =
  | { ok: true; watchedCount: number }
  | SocketErrorAck;

export const REALTIME_CHANNEL_SCHEMAS = {
  [REDIS_CHANNELS.MESSAGE]: realtimeMessageEventSchema,
  [REDIS_CHANNELS.READ]: realtimeConversationReadEventSchema,
  [REDIS_CHANNELS.NOTIFICATION]: realtimeNotificationEventSchema,
  [REDIS_CHANNELS.CONTROL_EVICT]: realtimeEvictEventSchema,
  [REDIS_CHANNELS.CONTROL_DISCONNECT]: realtimeDisconnectEventSchema,
} as const;

export type RealtimeEventPayloadMap = {
  [REDIS_CHANNELS.MESSAGE]: RealtimeMessageEvent;
  [REDIS_CHANNELS.READ]: RealtimeConversationReadEvent;
  [REDIS_CHANNELS.NOTIFICATION]: RealtimeNotificationEvent;
  [REDIS_CHANNELS.CONTROL_EVICT]: RealtimeEvictEvent;
  [REDIS_CHANNELS.CONTROL_DISCONNECT]: RealtimeDisconnectEvent;
};
