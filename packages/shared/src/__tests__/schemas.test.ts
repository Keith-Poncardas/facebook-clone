import { describe, expect, it } from 'vitest';
import {
  conversationRoomActionSchema,
  createCommentSchema,
  createGroupConversationSchema,
  createPostSchema,
  cursorPaginationSchema,
  LIMITS,
  mediaUploadMetadataSchema,
  presenceQuerySchema,
  presenceSubscriptionSchema,
  REDIS_CHANNELS,
  REDIS_KEYS,
  realtimeDisconnectEventSchema,
  realtimeEvictEventSchema,
  realtimeMessageEventSchema,
  realtimeMessageUnreadEventSchema,
  realtimeNotificationEventSchema,
  sendMessageSchema,
  SOCKET_EVENTS,
  SOCKET_ROOMS,
  typingClientEventSchema,
  usernameSchema,
  uuidSchema,
} from '../index.js';

const UUID_1 = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const UUID_2 = '01937f5e-8a2b-7c3d-9e4f-1234567890a2';
const UUID_3 = '01937f5e-8a2b-7c3d-9e4f-1234567890a3';
const UUID_4 = '01937f5e-8a2b-7c3d-9e4f-1234567890a4';
const UUID_5 = '01937f5e-8a2b-7c3d-9e4f-1234567890a5';

describe('@repo/shared constants, keys & Zod schemas', () => {
  it('exports authoritative domain caps and canonical Redis keys', () => {
    expect(LIMITS.POST_CONTENT_MAX_LENGTH).toBe(5_000);
    expect(LIMITS.POST_MAX_IMAGES).toBe(4);
    expect(LIMITS.POST_IMAGE_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(LIMITS.AVATAR_IMAGE_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(LIMITS.COMMENT_CONTENT_MAX_LENGTH).toBe(2_000);
    expect(LIMITS.COMMENT_MAX_DEPTH).toBe(3);
    expect(LIMITS.MESSAGE_BODY_MAX_LENGTH).toBe(2_000);
    expect(LIMITS.GROUP_CHAT_MAX_MEMBERS).toBe(50);
    expect(LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS).toBe(30);
    expect(LIMITS.REALTIME_TOKEN_TTL_SECONDS).toBe(60);

    expect(REDIS_CHANNELS.MESSAGE).toBe('rt:events:message');
    expect(REDIS_CHANNELS.NOTIFICATION).toBe('rt:events:notification');
    expect(REDIS_CHANNELS.CONTROL_EVICT).toBe('rt:control:evict');
    expect(REDIS_CHANNELS.CONTROL_DISCONNECT).toBe('rt:control:disconnect');

    expect(REDIS_KEYS.presenceUser(UUID_1)).toBe(`presence:user:${UUID_1}`);
    expect(REDIS_KEYS.unreadNotifications(UUID_1)).toBe(`cache:unread:notif:${UUID_1}`);
    expect(REDIS_KEYS.profileCache('Alice_99')).toBe('cache:profile:alice_99');
    expect(REDIS_KEYS.betterAuthSession('tok_123')).toBe('ba:session:tok_123');
    // Colon in identifier is percent-encoded so user input cannot spoof another scope
    expect(REDIS_KEYS.rateLimit('auth:signin', '127.0.0.1:admin')).toBe(
      'rl:auth%3Asignin:127.0.0.1%3Aadmin',
    );

    expect(SOCKET_ROOMS.conversation(UUID_1)).toBe(`conv:${UUID_1}`);
    expect(SOCKET_ROOMS.user(UUID_1)).toBe(`user:${UUID_1}`);
    expect(SOCKET_ROOMS.presence(UUID_1)).toBe(`presence:${UUID_1}`);
    expect(SOCKET_EVENTS.CONVERSATION_JOIN).toBe('conversation:join');
    expect(SOCKET_EVENTS.MESSAGE_NEW).toBe('message:new');
    expect(SOCKET_EVENTS.REALTIME_DISCONNECTED).toBe('realtime:disconnected');
  });

  it('validates RFC 9562 UUIDv7 and username rules', () => {
    expect(uuidSchema.safeParse(UUID_1).success).toBe(true);
    expect(uuidSchema.safeParse('not-a-uuid').success).toBe(false);

    expect(usernameSchema.safeParse('alice_99').success).toBe(true);
    expect(usernameSchema.safeParse('abc').success).toBe(true);
    expect(usernameSchema.safeParse('a'.repeat(30)).success).toBe(true);
    expect(usernameSchema.safeParse('ab').success).toBe(false);
    expect(usernameSchema.safeParse('a'.repeat(31)).success).toBe(false);
    expect(usernameSchema.safeParse('Alice_99').success).toBe(false);
    expect(usernameSchema.safeParse('alice-99').success).toBe(false);
    expect(usernameSchema.safeParse('alice 99').success).toBe(false);
  });

  it('enforces post content caps, 4-image max, unique IDs, and non-empty invariant', () => {
    expect(createPostSchema.parse({ content: 'a'.repeat(5_000) }).visibility).toBe('PUBLIC');
    expect(createPostSchema.safeParse({ content: 'a'.repeat(5_001) }).success).toBe(false);

    expect(
      createPostSchema.safeParse({ mediaAssetIds: [UUID_1, UUID_2, UUID_3, UUID_4] }).success,
    ).toBe(true);
    expect(
      createPostSchema.safeParse({
        mediaAssetIds: [UUID_1, UUID_2, UUID_3, UUID_4, UUID_5],
      }).success,
    ).toBe(false);
    expect(
      createPostSchema.safeParse({ mediaAssetIds: [UUID_1, UUID_1] }).success,
    ).toBe(false);

    // Share-only post is valid; completely empty post is rejected
    expect(createPostSchema.safeParse({ sharedPostId: UUID_1 }).success).toBe(true);
    expect(createPostSchema.safeParse({ content: '   ', mediaAssetIds: [] }).success).toBe(false);
  });

  it('enforces post image (4 MB, incl. GIF) and avatar (2 MB, no GIF) media upload rules', () => {
    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'POST_IMAGE',
        mimeType: 'image/gif',
        byteSize: LIMITS.POST_IMAGE_MAX_BYTES,
      }).success,
    ).toBe(true);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'POST_IMAGE',
        mimeType: 'image/jpeg',
        byteSize: LIMITS.POST_IMAGE_MAX_BYTES + 1,
      }).success,
    ).toBe(false);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'AVATAR',
        mimeType: 'image/webp',
        byteSize: LIMITS.AVATAR_IMAGE_MAX_BYTES,
      }).success,
    ).toBe(true);

    // GIF avatars are explicitly forbidden
    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'AVATAR',
        mimeType: 'image/gif',
        byteSize: 1024,
      }).success,
    ).toBe(false);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'AVATAR',
        mimeType: 'image/png',
        byteSize: LIMITS.AVATAR_IMAGE_MAX_BYTES + 1,
      }).success,
    ).toBe(false);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'POST_IMAGE',
        mimeType: 'text/html',
        byteSize: 100,
      }).success,
    ).toBe(false);
  });

  it('enforces 2,000-char comment cap, strict text-only messaging, and 50-member group cap', () => {
    expect(createCommentSchema.safeParse({ content: 'a'.repeat(2_000) }).success).toBe(true);
    expect(createCommentSchema.safeParse({ content: 'a'.repeat(2_001) }).success).toBe(false);
    expect(createCommentSchema.safeParse({ content: '   ' }).success).toBe(false);

    expect(sendMessageSchema.safeParse({ body: 'Hello world' }).success).toBe(true);
    expect(sendMessageSchema.safeParse({ body: 'a'.repeat(2_001) }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ body: '   ' }).success).toBe(false);
    // Strict text-only messaging rejects attachment/file payloads
    expect(
      sendMessageSchema.safeParse({ body: 'Hi', attachments: ['https://cdn.example/a.png'] })
        .success,
    ).toBe(false);
    expect(
      sendMessageSchema.safeParse({ body: 'Hi', imageUrl: 'https://cdn.example/a.png' }).success,
    ).toBe(false);

    // 49 other members + creator = 50 total (allowed); 50 other members = 51 total (rejected)
    const makeUniqueIds = (count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const suffix = idx.toString(16).padStart(12, '0');
        return `01937f5e-8a2b-7c3d-9e4f-${suffix}`;
      });

    expect(
      createGroupConversationSchema.safeParse({
        name: 'Team Chat',
        memberIds: makeUniqueIds(49),
      }).success,
    ).toBe(true);
    expect(
      createGroupConversationSchema.safeParse({
        name: 'Too Large',
        memberIds: makeUniqueIds(50),
      }).success,
    ).toBe(false);

    expect(cursorPaginationSchema.parse({}).limit).toBe(20);
    expect(cursorPaginationSchema.safeParse({ limit: 51 }).success).toBe(false);
  });

  it('validates all four realtime Pub/Sub event contracts', () => {
    const nowIso = '2026-12-01T16:50:00.000Z';

    expect(
      realtimeMessageEventSchema.safeParse({
        conversationId: UUID_1,
        recipientUserIds: [UUID_2, UUID_3],
        message: {
          id: UUID_4,
          conversationId: UUID_1,
          senderId: UUID_2,
          senderName: 'Alice',
          senderUsername: 'alice',
          senderImage: null,
          body: 'Hey there',
          createdAt: nowIso,
        },
      }).success,
    ).toBe(true);

    expect(
      realtimeNotificationEventSchema.safeParse({
        recipientId: UUID_1,
        notification: {
          id: UUID_2,
          recipientId: UUID_1,
          actorId: UUID_3,
          type: 'POST_LIKE',
          postId: UUID_4,
          commentId: null,
          isRead: false,
          createdAt: nowIso,
        },
        unreadCount: 3,
      }).success,
    ).toBe(true);

    expect(
      realtimeEvictEventSchema.safeParse({
        userId: UUID_1,
        conversationId: UUID_2,
        reason: 'removed',
      }).success,
    ).toBe(true);

    expect(
      realtimeDisconnectEventSchema.safeParse({
        userId: UUID_1,
        reason: 'account_deleted',
      }).success,
    ).toBe(true);

    expect(
      realtimeDisconnectEventSchema.safeParse({
        userId: UUID_1,
        sessionId: UUID_2,
        reason: 'session_revoked',
      }).success,
    ).toBe(true);

    expect(
      realtimeMessageUnreadEventSchema.safeParse({
        conversationId: UUID_1,
        messageId: UUID_2,
        senderId: UUID_3,
        createdAt: nowIso,
      }).success,
    ).toBe(true);

    expect(conversationRoomActionSchema.safeParse({ conversationId: UUID_1 }).success).toBe(true);
    expect(
      conversationRoomActionSchema.safeParse({ conversationId: UUID_1, extra: true }).success,
    ).toBe(false);
    expect(typingClientEventSchema.safeParse({ conversationId: UUID_1 }).success).toBe(true);
    expect(presenceQuerySchema.safeParse({ userIds: [UUID_1, UUID_2] }).success).toBe(true);
    expect(presenceQuerySchema.safeParse({ userIds: [] }).success).toBe(false);
    expect(presenceSubscriptionSchema.safeParse({ userIds: [UUID_1] }).success).toBe(true);
  });
});
