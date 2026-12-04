import { AppError, REDIS_KEYS, REDIS_TTLS, type RealtimeNotificationPayload } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { assertSameOrigin } from '@/lib/csrf';
import {
  createNotificationReadPatchHandler,
  createNotificationsGetHandler,
  createNotificationsReadAllPostHandler,
  createNotificationsUnreadCountGetHandler,
} from '@/lib/notification-route-handlers';
import {
  buildNotificationExcerpt,
  buildNotificationHref,
  formatNotificationActionText,
  parseNotificationFilter,
  realtimePayloadToNotificationDto,
} from '@/lib/notification-types';
import {
  buildNotificationDedupKey,
  createNotification,
  getUnreadNotificationsCount,
  invalidateUnreadNotificationsCache,
} from '@/lib/notifications';

const ALICE_ID = '0195b6c1-0000-7000-8000-000000000101';
const BOB_ID = '0195b6c1-0000-7000-8000-000000000102';
const POST_ID = '0195b6c1-0000-7000-8000-000000000201';
const COMMENT_ID = '0195b6c1-0000-7000-8000-000000000301';
const NOTIF_ID = '0195b6c1-0000-7000-8000-000000000401';
const STORY_ID = '0195b6c1-0000-7000-8000-000000000501';
const CONV_ID = '0195b6c1-0000-7000-8000-000000000601';
const MSG_ID = '0195b6c1-0000-7000-8000-000000000701';

const aliceSession = {
  user: {
    id: ALICE_ID,
    name: 'Alice',
    username: 'alice',
    email: 'alice@example.com',
    image: null,
    themePreference: 'system' as const,
  },
  session: {
    id: '0195b6c1-0000-7000-8000-000000000901',
    token: 'tok-1',
    userId: ALICE_ID,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
  },
};

function createFakeDbReturningCount(value: number) {
  const where = vi.fn().mockResolvedValue([{ value }]);
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  const insert = vi.fn();
  return {
    db: { select, insert } as unknown as Parameters<typeof getUnreadNotificationsCount>[0]['db'],
    select,
    insert,
  };
}

describe('notification-types pure helpers', () => {
  it('builds deterministic dedup keys only for the 4 toggleable notification types', () => {
    expect(
      buildNotificationDedupKey({
        type: 'POST_LIKE',
        postId: POST_ID.toUpperCase(),
      }),
    ).toBe(`POST_LIKE:${POST_ID}`);
    expect(
      buildNotificationDedupKey({
        type: 'COMMENT_LIKE',
        commentId: COMMENT_ID.toUpperCase(),
      }),
    ).toBe(`COMMENT_LIKE:${COMMENT_ID}`);
    expect(buildNotificationDedupKey({ type: 'NEW_FOLLOWER' })).toBe('NEW_FOLLOWER');
    expect(buildNotificationDedupKey({ type: 'FRIEND_REQUEST' })).toBe('FRIEND_REQUEST');

    expect(buildNotificationDedupKey({ type: 'POST_COMMENT', postId: POST_ID })).toBeNull();
    expect(buildNotificationDedupKey({ type: 'COMMENT_REPLY', commentId: COMMENT_ID })).toBeNull();
    expect(buildNotificationDedupKey({ type: 'POST_SHARE', postId: POST_ID })).toBeNull();
    expect(buildNotificationDedupKey({ type: 'FRIEND_ACCEPT' })).toBeNull();
    expect(
      buildNotificationDedupKey({
        type: 'STORY_HEART',
        storyId: STORY_ID.toUpperCase(),
      }),
    ).toBe(`STORY_HEART:${STORY_ID}`);
    expect(
      buildNotificationDedupKey({
        type: 'STORY_REPLY',
        messageId: MSG_ID.toUpperCase(),
      }),
    ).toBe(`STORY_REPLY:${MSG_ID}`);
  });

  it('resolves deep-link hrefs accurately for all 8 notification types', () => {
    expect(
      buildNotificationHref({
        type: 'POST_LIKE',
        actorUsername: 'bob',
        postId: POST_ID,
        commentId: null,
      }),
    ).toBe(`/posts/${POST_ID}`);

    expect(
      buildNotificationHref({
        type: 'POST_SHARE',
        actorUsername: 'bob',
        postId: POST_ID,
        commentId: null,
      }),
    ).toBe(`/posts/${POST_ID}`);

    expect(
      buildNotificationHref({
        type: 'POST_COMMENT',
        actorUsername: 'bob',
        postId: POST_ID,
        commentId: COMMENT_ID,
      }),
    ).toBe(`/posts/${POST_ID}?comment=${COMMENT_ID}#comment-${COMMENT_ID}`);

    expect(
      buildNotificationHref({
        type: 'COMMENT_REPLY',
        actorUsername: 'bob',
        postId: POST_ID,
        commentId: COMMENT_ID,
      }),
    ).toBe(`/posts/${POST_ID}?comment=${COMMENT_ID}#comment-${COMMENT_ID}`);

    expect(
      buildNotificationHref({
        type: 'COMMENT_LIKE',
        actorUsername: 'bob',
        postId: POST_ID,
        commentId: COMMENT_ID,
      }),
    ).toBe(`/posts/${POST_ID}?comment=${COMMENT_ID}#comment-${COMMENT_ID}`);

    expect(
      buildNotificationHref({
        type: 'FRIEND_REQUEST',
        actorUsername: 'bob',
        postId: null,
        commentId: null,
      }),
    ).toBe('/friends?tab=incoming');

    expect(
      buildNotificationHref({
        type: 'FRIEND_ACCEPT',
        actorUsername: 'bob',
        postId: null,
        commentId: null,
      }),
    ).toBe('/u/bob');

    expect(
      buildNotificationHref({
        type: 'NEW_FOLLOWER',
        actorUsername: 'bob',
        postId: null,
        commentId: null,
      }),
    ).toBe('/u/bob');

    // Fallback when postId is missing
    expect(
      buildNotificationHref({
        type: 'POST_LIKE',
        actorUsername: 'bob',
        postId: null,
        commentId: null,
      }),
    ).toBe('/u/bob');
  });

  it('formats action copy, truncates excerpts safely, parses filter, and maps realtime payloads', () => {
    expect(formatNotificationActionText('POST_LIKE')).toBe('liked your post');
    expect(formatNotificationActionText('POST_COMMENT')).toBe('commented on your post');
    expect(formatNotificationActionText('COMMENT_REPLY')).toBe('replied to your comment');
    expect(formatNotificationActionText('COMMENT_LIKE')).toBe('liked your comment');
    expect(formatNotificationActionText('POST_SHARE')).toBe('shared your post');
    expect(formatNotificationActionText('FRIEND_REQUEST')).toBe('sent you a friend request');
    expect(formatNotificationActionText('FRIEND_ACCEPT')).toBe('accepted your friend request');
    expect(formatNotificationActionText('NEW_FOLLOWER')).toBe('started following you');

    expect(buildNotificationExcerpt('   ')).toBeNull();
    expect(buildNotificationExcerpt('Hello   world\nagain', 20)).toBe('Hello world again');
    expect(buildNotificationExcerpt('abcdefghij', 6)).toBe('abcde…');

    expect(parseNotificationFilter('unread')).toBe('unread');
    expect(parseNotificationFilter('UNREAD')).toBe('unread');
    expect(parseNotificationFilter('other')).toBe('all');
    expect(parseNotificationFilter(null)).toBe('all');

    const payload: RealtimeNotificationPayload = {
      id: NOTIF_ID,
      recipientId: ALICE_ID,
      actorId: BOB_ID,
      actorName: 'Bob Ross',
      actorUsername: 'bob_ross',
      actorImage: null,
      type: 'COMMENT_REPLY',
      postId: POST_ID,
      commentId: COMMENT_ID,
      postExcerpt: 'Happy trees',
      commentExcerpt: 'Great reply!',
      isRead: false,
      createdAt: '2026-12-03T01:35:00.000Z',
    };

    const dto = realtimePayloadToNotificationDto(payload);
    expect(dto.actor).toEqual({
      id: BOB_ID,
      name: 'Bob Ross',
      username: 'bob_ross',
      image: null,
    });
    expect(dto.href).toBe(`/posts/${POST_ID}?comment=${COMMENT_ID}#comment-${COMMENT_ID}`);
    expect(dto.commentExcerpt).toBe('Great reply!');

    // FEAT-003: STORY_HEART & STORY_REPLY deep-links and live realtime mapping
    expect(formatNotificationActionText('STORY_HEART')).toBe('loved your story');
    expect(formatNotificationActionText('STORY_REPLY')).toBe('replied to your story');

    const heartDto = realtimePayloadToNotificationDto({
      id: NOTIF_ID,
      recipientId: ALICE_ID,
      actorId: BOB_ID,
      actorName: 'Bob Ross',
      actorUsername: 'bob_ross',
      actorImage: null,
      type: 'STORY_HEART',
      postId: null,
      commentId: null,
      storyId: STORY_ID,
      conversationId: null,
      storyExcerpt: 'My morning run',
      isRead: false,
      createdAt: '2026-12-04T04:00:00.000Z',
    });
    expect(heartDto.href).toBe(`/stories/${STORY_ID}`);
    expect(heartDto.storyId).toBe(STORY_ID);
    expect(heartDto.storyExcerpt).toBe('My morning run');

    const replyDto = realtimePayloadToNotificationDto({
      id: NOTIF_ID,
      recipientId: ALICE_ID,
      actorId: BOB_ID,
      actorName: 'Bob Ross',
      actorUsername: 'bob_ross',
      actorImage: null,
      type: 'STORY_REPLY',
      postId: null,
      commentId: null,
      storyId: STORY_ID,
      conversationId: CONV_ID,
      storyExcerpt: 'Looks awesome!',
      isRead: false,
      createdAt: '2026-12-04T04:01:00.000Z',
    });
    expect(replyDto.href).toBe(`/messages?c=${CONV_ID}`);
    expect(replyDto.conversationId).toBe(CONV_ID);
    expect(replyDto.storyExcerpt).toBe('Looks awesome!');
  });
});

describe('notifications service caching & self-suppression', () => {
  it('serves unread count from Redis cache hit without querying PostgreSQL', async () => {
    const { db, select } = createFakeDbReturningCount(99);
    const redis = {
      get: vi.fn().mockResolvedValue('7'),
      set: vi.fn(),
      del: vi.fn(),
    };

    const count = await getUnreadNotificationsCount({ db, redis }, ALICE_ID);
    expect(count).toBe(7);
    expect(redis.get).toHaveBeenCalledWith(REDIS_KEYS.unreadNotifications(ALICE_ID));
    expect(select).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('queries PostgreSQL and populates Redis with 300s TTL on cache miss', async () => {
    const { db, select } = createFakeDbReturningCount(5);
    const redis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn(),
    };

    const count = await getUnreadNotificationsCount({ db, redis }, ALICE_ID);
    expect(count).toBe(5);
    expect(select).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      REDIS_KEYS.unreadNotifications(ALICE_ID),
      '5',
      'EX',
      REDIS_TTLS.UNREAD_NOTIF_SECONDS,
    );
  });

  it('falls back gracefully to PostgreSQL when Redis throws during get/set/del', async () => {
    const { db } = createFakeDbReturningCount(3);
    const redis = {
      get: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      set: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      del: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    };

    const count = await getUnreadNotificationsCount({ db, redis }, ALICE_ID);
    expect(count).toBe(3);

    await expect(invalidateUnreadNotificationsCache(redis, ALICE_ID)).resolves.toBeUndefined();
  });

  it('short-circuits self-triggered notifications before touching PostgreSQL or Redis', async () => {
    const { db, insert } = createFakeDbReturningCount(0);
    const publishNotification = vi.fn();

    const result = await createNotification(
      { db, redis: null, publishNotification },
      {
        recipientId: ALICE_ID,
        actorId: ALICE_ID.toUpperCase(),
        type: 'POST_LIKE',
        postId: POST_ID,
      },
    );

    expect(result).toEqual({ created: false, notification: null });
    expect(insert).not.toHaveBeenCalled();
    expect(publishNotification).not.toHaveBeenCalled();
  });
});

describe('notifications route handlers', () => {
  it('GET /api/notifications enforces auth, validates query params, and returns no-store JSON', async () => {
    const unauthHandler = createNotificationsGetHandler({
      requireSession: vi.fn().mockRejectedValue(AppError.unauthorized()),
    });
    const unauthRes = await unauthHandler(new Request('http://localhost:3000/api/notifications'));
    expect(unauthRes.status).toBe(401);

    const listMock = vi.fn().mockResolvedValue({
      items: [],
      nextCursor: null,
      unreadCount: 2,
    });
    const handler = createNotificationsGetHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      list: listMock,
    });

    const badFilterRes = await handler(
      new Request('http://localhost:3000/api/notifications?filter=invalid'),
    );
    expect(badFilterRes.status).toBe(400);

    const badLimitRes = await handler(
      new Request('http://localhost:3000/api/notifications?limit=999'),
    );
    expect(badLimitRes.status).toBe(400);

    const okRes = await handler(
      new Request('http://localhost:3000/api/notifications?filter=unread&limit=10'),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRes.json()).toEqual({ items: [], nextCursor: null, unreadCount: 2 });
    expect(listMock).toHaveBeenCalledWith(ALICE_ID, {
      cursor: undefined,
      limit: 10,
      filter: 'unread',
    });
  });

  it('GET /api/notifications/unread-count returns unread count with no-store header', async () => {
    const handler = createNotificationsUnreadCountGetHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      getUnreadCount: vi.fn().mockResolvedValue(4),
    });

    const res = await handler(new Request('http://localhost:3000/api/notifications/unread-count'));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ unreadCount: 4 });
  });

  it('PATCH /api/notifications/[id]/read enforces CSRF, UUID validation, and ownership errors', async () => {
    const csrfRes = await createNotificationReadPatchHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: (req) => assertSameOrigin(req, ['http://localhost:3000']),
    })(
      new Request(`http://localhost:3000/api/notifications/${NOTIF_ID}/read`, {
        method: 'PATCH',
        headers: { origin: 'https://evil.example' },
      }),
      { params: Promise.resolve({ id: NOTIF_ID }) },
    );
    expect(csrfRes.status).toBe(403);

    const badUuidRes = await createNotificationReadPatchHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: vi.fn(),
    })(
      new Request('http://localhost:3000/api/notifications/not-a-uuid/read', {
        method: 'PATCH',
      }),
      { params: Promise.resolve({ id: 'not-a-uuid' }) },
    );
    expect(badUuidRes.status).toBe(400);

    const forbiddenRes = await createNotificationReadPatchHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: vi.fn(),
      markRead: vi.fn().mockRejectedValue(AppError.forbidden('Forbidden')),
    })(
      new Request(`http://localhost:3000/api/notifications/${NOTIF_ID}/read`, {
        method: 'PATCH',
      }),
      { params: Promise.resolve({ id: NOTIF_ID }) },
    );
    expect(forbiddenRes.status).toBe(403);

    const okRes = await createNotificationReadPatchHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: vi.fn(),
      markRead: vi.fn().mockResolvedValue({
        id: NOTIF_ID,
        isRead: true,
        readAt: '2026-12-03T01:40:00.000Z',
        unreadCount: 1,
      }),
    })(
      new Request(`http://localhost:3000/api/notifications/${NOTIF_ID}/read`, {
        method: 'PATCH',
      }),
      { params: Promise.resolve({ id: NOTIF_ID }) },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRes.json()).toEqual({
      id: NOTIF_ID,
      isRead: true,
      readAt: '2026-12-03T01:40:00.000Z',
      unreadCount: 1,
    });
  });

  it('POST /api/notifications/read-all enforces CSRF, auth, and returns reset unreadCount', async () => {
    const csrfRes = await createNotificationsReadAllPostHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: (req) => assertSameOrigin(req, ['http://localhost:3000']),
    })(
      new Request('http://localhost:3000/api/notifications/read-all', {
        method: 'POST',
        headers: { origin: 'https://evil.example' },
      }),
    );
    expect(csrfRes.status).toBe(403);

    const okRes = await createNotificationsReadAllPostHandler({
      requireSession: vi.fn().mockResolvedValue(aliceSession),
      checkOrigin: vi.fn(),
      markAllRead: vi.fn().mockResolvedValue({ updatedCount: 3, unreadCount: 0 }),
    })(new Request('http://localhost:3000/api/notifications/read-all', { method: 'POST' }));

    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRes.json()).toEqual({ updatedCount: 3, unreadCount: 0 });
  });
});
