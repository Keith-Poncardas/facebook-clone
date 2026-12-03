import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  and,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  inArray,
  migrateDb,
  notifications,
  users,
} from '@repo/db';
import {
  AppError,
  REDIS_CHANNELS,
  REDIS_KEYS,
  type RealtimeNotificationEvent,
} from '@repo/shared';
import {
  closeRedisClients,
  createRedisClient,
  createRedisSubscriber,
  subscribeRealtimeEvent,
} from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createComment, likeComment, unlikeComment } from '@/lib/comments';
import { followUser, unfollowUser } from '@/lib/follows';
import {
  acceptFriendRequest,
  cancelFriendRequest,
  sendFriendRequest,
} from '@/lib/friendships';
import {
  createGroupConversation,
  createOrGetDirectConversation,
  sendConversationMessage,
} from '@/lib/messaging';
import {
  getUnreadNotificationsCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '@/lib/notifications';
import { createPost, likePost, sharePost, unlikePost } from '@/lib/posts';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P5-S3 integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for P5-S3 integration tests.');
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `test:p5s3:${runId}:`;

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redisPub = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
const redisSub = createRedisSubscriber({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];
const createdConversationIds: string[] = [];

async function seedUser(suffix: string, displayName?: string) {
  const id = generateUuidV7();
  const username = `p5s3_${runId}_${suffix}`.slice(0, 30);
  const name = displayName ?? `Notif User ${suffix}`;
  await db.insert(users).values({
    id,
    name,
    email: `${username}@private-notif-test.example.com`,
    username,
    bio: null,
  });
  createdUserIds.push(id);
  return { id, name, username };
}

async function waitFor<T>(
  predicate: () => T | undefined,
  timeoutMs = 3_000,
  intervalMs = 25,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = predicate();
    if (found !== undefined) {
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for realtime notification event.`);
}

describe('P5-S3 Real-Time Notifications Integration (PostgreSQL + Redis)', () => {
  const publishedEvents: RealtimeNotificationEvent[] = [];
  let unsubscribeNotif: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL });
    await redisPub.connect();
    await redisSub.connect();
    unsubscribeNotif = await subscribeRealtimeEvent(
      redisSub,
      REDIS_CHANNELS.NOTIFICATION,
      (payload) => {
        publishedEvents.push(payload);
      },
    );
  });

  afterAll(async () => {
    if (unsubscribeNotif) {
      await unsubscribeNotif();
    }
    if (createdConversationIds.length > 0) {
      await db
        .delete(conversations)
        .where(inArray(conversations.id, createdConversationIds))
        .catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      for (const userId of createdUserIds) {
        await redisPub
          .del(`${keyPrefix}${REDIS_KEYS.unreadNotifications(userId)}`)
          .catch(() => undefined);
      }
      await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => undefined);
    }
    await Promise.allSettled([redisPub.quit(), redisSub.quit()]);
    await closeRedisClients();
    await closeDb();
  });

  it('persists all 8 social triggers (including reciprocal friend auto-accept) and publishes live rt:events:notification events', async () => {
    const alice = await seedUser('a1', 'Alice Triggers');
    const bob = await seedUser('b1', 'Bob Actor');
    const carol = await seedUser('c1', 'Carol Replier');

    const serviceDeps = { db, redis: redisPub, keyPrefix };

    // Create a PUBLIC post authored by Alice
    const alicePost = await createPost(serviceDeps, alice.id, {
      content: 'Alice public post for all 8 notification triggers',
      visibility: 'PUBLIC',
    });

    // 1. POST_LIKE (Bob likes Alice's post)
    await likePost(serviceDeps, bob.id, alicePost.id);
    const evPostLike = await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === alice.id &&
          e.notification.actorId === bob.id &&
          e.notification.type === 'POST_LIKE' &&
          e.notification.postId === alicePost.id,
      ),
    );
    expect(evPostLike.notification.actorUsername).toBe(bob.username);
    expect(evPostLike.unreadCount).toBe(1);

    // 2. POST_COMMENT (Bob comments at Level 1 on Alice's post)
    const { comment: bobComment } = await createComment(serviceDeps, bob.id, alicePost.id, {
      content: 'Nice post Alice!',
    });
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === alice.id &&
          e.notification.actorId === bob.id &&
          e.notification.type === 'POST_COMMENT' &&
          e.notification.commentId === bobComment.id,
      ),
    );

    // 3. COMMENT_REPLY (Carol replies to Bob's Level 1 comment -> Bob receives COMMENT_REPLY)
    const { comment: carolReply } = await createComment(serviceDeps, carol.id, alicePost.id, {
      content: 'Replying to Bob!',
      parentCommentId: bobComment.id,
    });
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === bob.id &&
          e.notification.actorId === carol.id &&
          e.notification.type === 'COMMENT_REPLY' &&
          e.notification.commentId === carolReply.id &&
          e.notification.postId === alicePost.id,
      ),
    );

    // 4. COMMENT_LIKE (Alice likes Bob's comment -> Bob receives COMMENT_LIKE)
    await likeComment(serviceDeps, alice.id, bobComment.id);
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === bob.id &&
          e.notification.actorId === alice.id &&
          e.notification.type === 'COMMENT_LIKE' &&
          e.notification.commentId === bobComment.id,
      ),
    );

    // 5. POST_SHARE (Bob shares Alice's public post -> Alice receives POST_SHARE)
    await sharePost(serviceDeps, bob.id, alicePost.id, {
      content: 'Sharing Alice post!',
      visibility: 'PUBLIC',
    });
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === alice.id &&
          e.notification.actorId === bob.id &&
          e.notification.type === 'POST_SHARE' &&
          e.notification.postId === alicePost.id,
      ),
    );

    // 6. FRIEND_REQUEST (Bob sends request to Alice -> Alice receives FRIEND_REQUEST)
    const frRes = await sendFriendRequest(serviceDeps, bob.id, alice.id);
    expect(frRes.action).toBe('REQUEST_SENT');
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === alice.id &&
          e.notification.actorId === bob.id &&
          e.notification.type === 'FRIEND_REQUEST',
      ),
    );

    // 7a. FRIEND_ACCEPT via explicit accept (Alice accepts Bob's request -> Bob receives FRIEND_ACCEPT)
    await acceptFriendRequest(serviceDeps, alice.id, bob.id);
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === bob.id &&
          e.notification.actorId === alice.id &&
          e.notification.type === 'FRIEND_ACCEPT',
      ),
    );

    // 7b. FRIEND_ACCEPT via atomic reciprocal auto-accept (Carol requests Alice, then Alice requests Carol -> Carol receives FRIEND_ACCEPT)
    await sendFriendRequest(serviceDeps, carol.id, alice.id);
    const autoAcceptRes = await sendFriendRequest(serviceDeps, alice.id, carol.id);
    expect(autoAcceptRes.action).toBe('AUTO_ACCEPTED');
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === carol.id &&
          e.notification.actorId === alice.id &&
          e.notification.type === 'FRIEND_ACCEPT',
      ),
    );

    // 8. NEW_FOLLOWER (Bob follows Alice -> Alice receives NEW_FOLLOWER)
    const followRes = await followUser(serviceDeps, bob.id, alice.id);
    expect(followRes.created).toBe(true);
    await waitFor(() =>
      publishedEvents.find(
        (e) =>
          e.recipientId === alice.id &&
          e.notification.actorId === bob.id &&
          e.notification.type === 'NEW_FOLLOWER',
      ),
    );

    // Confirm all 8 distinct types exist in PostgreSQL across Alice, Bob, Carol
    const persisted = await db
      .select({ type: notifications.type })
      .from(notifications)
      .where(inArray(notifications.recipientId, [alice.id, bob.id, carol.id]));

    const typesFound = new Set(persisted.map((row) => row.type));
    expect(typesFound).toEqual(
      new Set([
        'POST_LIKE',
        'POST_COMMENT',
        'COMMENT_REPLY',
        'COMMENT_LIKE',
        'POST_SHARE',
        'FRIEND_REQUEST',
        'FRIEND_ACCEPT',
        'NEW_FOLLOWER',
      ]),
    );
  });

  it('suppresses self-triggered notifications and never generates bell notifications for chat messages', async () => {
    const alice = await seedUser('self_a', 'Alice Self');
    const bob = await seedUser('self_b', 'Bob Chat');
    const serviceDeps = { db, redis: redisPub, keyPrefix };

    const post = await createPost(serviceDeps, alice.id, {
      content: 'Self interaction test post',
      visibility: 'PUBLIC',
    });

    // Self-like, self-comment, self-reply, self-comment-like, self-share
    await likePost(serviceDeps, alice.id, post.id);
    const { comment: selfComment } = await createComment(serviceDeps, alice.id, post.id, {
      content: 'Self top comment',
    });
    await createComment(serviceDeps, alice.id, post.id, {
      content: 'Self reply',
      parentCommentId: selfComment.id,
    });
    await likeComment(serviceDeps, alice.id, selfComment.id);
    await sharePost(serviceDeps, alice.id, post.id, {
      content: 'Self share',
      visibility: 'PUBLIC',
    });

    // Direct & group messaging between Bob and Alice
    const bobSender = { id: bob.id, name: bob.name, username: bob.username, image: null };
    const dm = await createOrGetDirectConversation({ db }, bob.id, alice.id);
    createdConversationIds.push(dm.conversation.id);
    await sendConversationMessage({ db }, dm.conversation.id, bobSender, { body: 'Hello DM!' });

    const group = await createGroupConversation({ db }, bob.id, {
      name: 'No Bell Group',
      memberIds: [alice.id],
    });
    createdConversationIds.push(group.id);
    await sendConversationMessage({ db }, group.id, bobSender, { body: 'Hello Group!' });

    const aliceNotifications = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientId, alice.id));

    expect(aliceNotifications).toHaveLength(0);
    expect(publishedEvents.filter((e) => e.recipientId === alice.id)).toHaveLength(0);
  });

  it('deduplicates toggle-spam cycles (POST_LIKE, COMMENT_LIKE, NEW_FOLLOWER, FRIEND_REQUEST) to 1 DB row and 1 live push', async () => {
    const alice = await seedUser('dedup_a', 'Alice Dedup');
    const bob = await seedUser('dedup_b', 'Bob Toggle');
    const serviceDeps = { db, redis: redisPub, keyPrefix };

    const post = await createPost(serviceDeps, alice.id, {
      content: 'Dedup test post',
      visibility: 'PUBLIC',
    });
    const { comment: aliceComment } = await createComment(serviceDeps, alice.id, post.id, {
      content: 'Alice comment for dedup',
    });

    // Cycle 1: POST_LIKE -> unlike -> like again
    await likePost(serviceDeps, bob.id, post.id);
    await unlikePost(serviceDeps, bob.id, post.id);
    await likePost(serviceDeps, bob.id, post.id);

    // Cycle 2: COMMENT_LIKE -> unlike -> like again
    await likeComment(serviceDeps, bob.id, aliceComment.id);
    await unlikeComment(serviceDeps, bob.id, aliceComment.id);
    await likeComment(serviceDeps, bob.id, aliceComment.id);

    // Cycle 3: NEW_FOLLOWER -> unfollow -> follow again
    await followUser(serviceDeps, bob.id, alice.id);
    await unfollowUser(serviceDeps, bob.id, alice.id);
    await followUser(serviceDeps, bob.id, alice.id);

    // Cycle 4: FRIEND_REQUEST -> cancel -> send again
    await sendFriendRequest(serviceDeps, bob.id, alice.id);
    await cancelFriendRequest(serviceDeps, bob.id, alice.id);
    await sendFriendRequest(serviceDeps, bob.id, alice.id);

    // Give Pub/Sub a moment to flush any events
    await new Promise((resolve) => setTimeout(resolve, 150));

    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.recipientId, alice.id), eq(notifications.actorId, bob.id)));

    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.type === 'POST_LIKE')).toHaveLength(1);
    expect(rows.filter((r) => r.type === 'COMMENT_LIKE')).toHaveLength(1);
    expect(rows.filter((r) => r.type === 'NEW_FOLLOWER')).toHaveLength(1);
    expect(rows.filter((r) => r.type === 'FRIEND_REQUEST')).toHaveLength(1);

    const aliceEvents = publishedEvents.filter((e) => e.recipientId === alice.id);
    expect(aliceEvents).toHaveLength(4);
  });

  it('supports keyset pagination without duplicates, enforces cross-user 403, and caches/invalidates Redis unread count', async () => {
    const alice = await seedUser('page_a', 'Alice Reader');
    const bob = await seedUser('page_b', 'Bob Sender');
    const charlie = await seedUser('page_c', 'Charlie Intruder');
    const serviceDeps = { db, redis: redisPub, keyPrefix };

    const post = await createPost(serviceDeps, alice.id, {
      content: 'Pagination test post',
      visibility: 'PUBLIC',
    });

    // Create 5 distinct POST_COMMENT notifications for Alice
    for (let i = 1; i <= 5; i += 1) {
      await createComment(serviceDeps, bob.id, post.id, {
        content: `Comment #${i}`,
      });
    }

    // Verify Redis cache population & TTL
    const cacheKey = `${keyPrefix}${REDIS_KEYS.unreadNotifications(alice.id)}`;
    const unreadInitial = await getUnreadNotificationsCount(serviceDeps, alice.id);
    expect(unreadInitial).toBe(5);
    const cachedRaw = await redisPub.get(cacheKey);
    expect(cachedRaw).toBe('5');
    const ttl = await redisPub.ttl(cacheKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);

    // Cursor paginate 2 items per page -> 3 pages totaling 5 unique items with no private email leaked
    const page1 = await listNotifications(serviceDeps, alice.id, { limit: 2, filter: 'all' });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.unreadCount).toBe(5);
    expect(JSON.stringify(page1)).not.toContain('private-notif-test.example.com');

    const page2 = await listNotifications(serviceDeps, alice.id, {
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
      filter: 'all',
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).toBeTruthy();

    const page3 = await listNotifications(serviceDeps, alice.id, {
      limit: 2,
      cursor: page2.nextCursor ?? undefined,
      filter: 'all',
    });
    expect(page3.items).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();

    const allIds = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(new Set(allIds).size).toBe(5);

    // Cross-user mark-read rejected with 403 Forbidden
    const firstNotifId = page1.items[0]!.id;
    await expect(markNotificationRead(serviceDeps, charlie.id, firstNotifId)).rejects.toSatisfy(
      (err: unknown) => err instanceof AppError && err.statusCode === 403,
    );

    // Missing UUID returns 404 Not Found
    await expect(
      markNotificationRead(serviceDeps, alice.id, generateUuidV7()),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.statusCode === 404);

    // Owner marks 1 read -> unreadCount drops to 4 and Redis cache updates to '4'
    const singleRead = await markNotificationRead(serviceDeps, alice.id, firstNotifId);
    expect(singleRead.isRead).toBe(true);
    expect(singleRead.unreadCount).toBe(4);
    expect(await redisPub.get(cacheKey)).toBe('4');

    // Idempotent repeat mark-read keeps unreadCount at 4 and original readAt
    const repeatRead = await markNotificationRead(serviceDeps, alice.id, firstNotifId);
    expect(repeatRead.unreadCount).toBe(4);
    expect(repeatRead.readAt).toBe(singleRead.readAt);

    // Unread filter returns only the 4 remaining unread notifications
    const unreadOnly = await listNotifications(serviceDeps, alice.id, { filter: 'unread', limit: 10 });
    expect(unreadOnly.items).toHaveLength(4);
    expect(unreadOnly.items.every((item) => !item.isRead)).toBe(true);

    // Mark all read -> updatedCount 4, unreadCount 0, Redis cache updated to '0'
    const allRead = await markAllNotificationsRead(serviceDeps, alice.id);
    expect(allRead).toEqual({ updatedCount: 4, unreadCount: 0 });
    expect(await redisPub.get(cacheKey)).toBe('0');
    expect(await getUnreadNotificationsCount(serviceDeps, alice.id)).toBe(0);
  });
});
