import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  and,
  createDb,
  eq,
  follows,
  friendships,
  generateUuidV7,
  inArray,
  migrateDb,
  or,
  users,
} from '@repo/db';
import { AppError, REDIS_KEYS } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  followUser,
  listUserFollowers,
  listUserFollowing,
  unfollowUser,
} from '@/lib/follows';
import {
  acceptFriendRequest,
  cancelFriendRequest,
  listPendingFriendRequests,
  listUserFriends,
  rejectFriendRequest,
  sendFriendRequest,
  unfriendUser,
} from '@/lib/friendships';
import { getPublicProfileByUsername } from '@/lib/profiles';
import {
  areAcceptedFriends,
  canonicalUserPair,
  getAcceptedFriendIds,
  getFollowingIds,
  getViewerRelationship,
  getViewerRelationshipsMap,
} from '@/lib/social-relationships';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for social graph integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for social graph integration tests.');
}

const runId = randomUUID().slice(0, 8);
const runPrefix = `p3s1_test:${runId}:`;

interface SeededTestUser {
  id: string;
  username: string;
  email: string;
  name: string;
}

describe('Live PostgreSQL + Redis Separate Friends & Following integration tests', () => {
  const { db, close } = createDb({ connectionUrl: TEST_DATABASE_URL });
  const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
  const createdUserIds: string[] = [];

  async function createTestUser(label: string): Promise<SeededTestUser> {
    const id = generateUuidV7();
    const username = `p3s1_${label}_${runId}`;
    const email = `${username}@private.example.com`;
    const name = `Social ${label.toUpperCase()}`;

    await db.insert(users).values({
      id,
      name,
      email,
      emailVerified: true,
      username,
      bio: `Bio for ${label}`,
      themePreference: 'system',
    });

    createdUserIds.push(id);
    return { id, username, email, name };
  }

  async function expectAppErrorStatus(fn: () => Promise<unknown>, expectedStatus: number) {
    let caught: unknown;
    try {
      await fn();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(expectedStatus);
    return caught as AppError;
  }

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL });
    await redis.connect();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeRedisClients();
    await close();
  });

  it('AC-1 & AC-2: enforces strict zero cross-coupling between friendships and follows across full lifecycle', async () => {
    const alice = await createTestUser('a1');
    const bob = await createTestUser('b1');

    // Warm profile caches so we can also assert Redis cache invalidation (AC-6)
    const aliceProfileBefore = await getPublicProfileByUsername(alice.username, {
      db,
      redis,
      keyPrefix: runPrefix,
    });
    expect(aliceProfileBefore?.counts.friends).toBe(0);
    expect(aliceProfileBefore?.counts.followers).toBe(0);

    const aliceCacheKey = `${runPrefix}${REDIS_KEYS.profileCache(alice.username)}`;
    expect(await redis.get(aliceCacheKey)).not.toBeNull();

    // 1. Alice sends friend request to Bob -> Bob accepts
    const sendRes = await sendFriendRequest(
      { db, redis, keyPrefix: runPrefix },
      alice.id,
      bob.id,
    );
    expect(sendRes.action).toBe('REQUEST_SENT');
    expect(sendRes.autoAccepted).toBe(false);
    expect(sendRes.relationship.friendshipStatus).toBe('PENDING_OUTGOING');
    expect(sendRes.relationship.isFollowing).toBe(false);

    // Role checks (AC-4): Alice (sender) cannot accept or reject; Bob (recipient) cannot cancel
    await expectAppErrorStatus(
      () => acceptFriendRequest({ db, redis, keyPrefix: runPrefix }, alice.id, bob.id),
      403,
    );
    await expectAppErrorStatus(
      () => rejectFriendRequest({ db, redis, keyPrefix: runPrefix }, alice.id, bob.id),
      403,
    );
    await expectAppErrorStatus(
      () => cancelFriendRequest({ db, redis, keyPrefix: runPrefix }, bob.id, alice.id),
      403,
    );

    const acceptRes = await acceptFriendRequest(
      { db, redis, keyPrefix: runPrefix },
      bob.id,
      alice.id,
    );
    expect(acceptRes.relationship.friendshipStatus).toBe('FRIENDS');
    expect(acceptRes.relationship.isFollowing).toBe(false);
    expect(await areAcceptedFriends(db, alice.id, bob.id)).toBe(true);

    // AC-1: Zero follows rows created by accepting a friend request
    const followsAfterAccept = await db
      .select()
      .from(follows)
      .where(
        or(
          and(eq(follows.followerId, alice.id), eq(follows.followingId, bob.id)),
          and(eq(follows.followerId, bob.id), eq(follows.followingId, alice.id)),
        ),
      );
    expect(followsAfterAccept).toHaveLength(0);

    // Profile cache invalidated after friend accept
    expect(await redis.get(aliceCacheKey)).toBeNull();
    const aliceProfileAfterFriend = await getPublicProfileByUsername(alice.username, {
      db,
      redis,
      keyPrefix: runPrefix,
    });
    expect(aliceProfileAfterFriend?.counts.friends).toBe(1);
    expect(aliceProfileAfterFriend?.counts.followers).toBe(0);

    // 2. Bob follows Alice independently -> unfollows Alice -> friendship MUST stay ACCEPTED
    const followRes = await followUser({ db, redis, keyPrefix: runPrefix }, bob.id, alice.id);
    expect(followRes.following).toBe(true);
    expect(followRes.created).toBe(true);
    expect(followRes.relationship.friendshipStatus).toBe('FRIENDS');
    expect(followRes.relationship.isFollowing).toBe(true);
    expect(await redis.get(aliceCacheKey)).toBeNull();

    // Re-warm cache, then unfollow
    const profileWithFollower = await getPublicProfileByUsername(alice.username, {
      db,
      redis,
      keyPrefix: runPrefix,
    });
    expect(profileWithFollower?.counts.followers).toBe(1);

    const unfollowRes = await unfollowUser({ db, redis, keyPrefix: runPrefix }, bob.id, alice.id);
    expect(unfollowRes.following).toBe(false);
    expect(unfollowRes.removed).toBe(true);
    expect(unfollowRes.relationship.friendshipStatus).toBe('FRIENDS');
    expect(await areAcceptedFriends(db, alice.id, bob.id)).toBe(true);

    // 3. Re-follow Alice, then UNFRIEND Alice -> follow row MUST remain intact!
    await followUser({ db, redis, keyPrefix: runPrefix }, bob.id, alice.id);
    const unfriendRes = await unfriendUser({ db, redis, keyPrefix: runPrefix }, alice.id, bob.id);
    expect(unfriendRes.relationship.friendshipStatus).toBe('NONE');
    expect(unfriendRes.relationship.isFollowedBy).toBe(true);
    expect(await areAcceptedFriends(db, alice.id, bob.id)).toBe(false);

    const bobRelAfterUnfriend = await getViewerRelationship(db, bob.id, alice.id);
    expect(bobRelAfterUnfriend.friendshipStatus).toBe('NONE');
    expect(bobRelAfterUnfriend.isFollowing).toBe(true);
    expect(await getFollowingIds(db, bob.id)).toContain(alice.id);
  });

  it('AC-3: resolves simultaneous reciprocal friend requests atomically into a single ACCEPTED row', async () => {
    const userA = await createTestUser('racea');
    const userB = await createTestUser('raceb');

    const [resA, resB] = await Promise.all([
      sendFriendRequest({ db, redis, keyPrefix: runPrefix }, userA.id, userB.id),
      sendFriendRequest({ db, redis, keyPrefix: runPrefix }, userB.id, userA.id),
    ]);

    const actions = [resA.action, resB.action].sort();
    expect(actions).toEqual(['AUTO_ACCEPTED', 'REQUEST_SENT']);
    expect([resA.autoAccepted, resB.autoAccepted].filter(Boolean)).toHaveLength(1);

    const [lowId, highId] = canonicalUserPair(userA.id, userB.id);
    const rows = await db
      .select()
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('ACCEPTED');
    expect(rows[0]?.acceptedAt).not.toBeNull();
    expect(rows[0]?.userLowId).toBe(lowId);
    expect(rows[0]?.userHighId).toBe(highId);

    // Zero follows rows created by reciprocal auto-accept
    const followRows = await db
      .select()
      .from(follows)
      .where(
        or(
          and(eq(follows.followerId, userA.id), eq(follows.followingId, userB.id)),
          and(eq(follows.followerId, userB.id), eq(follows.followingId, userA.id)),
        ),
      );
    expect(followRows).toHaveLength(0);

    // Sending again after already friends returns 409 Conflict
    await expectAppErrorStatus(
      () => sendFriendRequest({ db, redis, keyPrefix: runPrefix }, userA.id, userB.id),
      409,
    );
  });

  it('AC-4: enforces self-action rejection, cancel/reject lifecycle, and Redis friend-request rate limiting', async () => {
    const user = await createTestUser('rl');
    const peer1 = await createTestUser('rlp1');
    const peer2 = await createTestUser('rlp2');
    const peer3 = await createTestUser('rlp3');

    await expectAppErrorStatus(
      () => sendFriendRequest({ db, redis, keyPrefix: runPrefix }, user.id, user.id),
      400,
    );
    await expectAppErrorStatus(
      () => followUser({ db, redis, keyPrefix: runPrefix }, user.id, user.id),
      400,
    );

    // Cancel & Reject flows
    await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, user.id, peer1.id);
    const canceled = await cancelFriendRequest({ db, redis, keyPrefix: runPrefix }, user.id, peer1.id);
    expect(canceled.relationship.friendshipStatus).toBe('NONE');

    await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, peer1.id, user.id);
    const rejected = await rejectFriendRequest({ db, redis, keyPrefix: runPrefix }, user.id, peer1.id);
    expect(rejected.relationship.friendshipStatus).toBe('NONE');

    // Enforce custom strict rate limit (limit: 2) on live Upstash Redis
    const tightPolicy = {
      scope: `friend:requests:test_${runId}`,
      limit: 2,
      windowSeconds: 60,
      failureMode: 'closed' as const,
    };

    await sendFriendRequest(
      { db, redis, keyPrefix: runPrefix, rateLimitPolicy: tightPolicy },
      user.id,
      peer1.id,
    );
    await sendFriendRequest(
      { db, redis, keyPrefix: runPrefix, rateLimitPolicy: tightPolicy },
      user.id,
      peer2.id,
    );

    const rateLimitError = await expectAppErrorStatus(
      () =>
        sendFriendRequest(
          { db, redis, keyPrefix: runPrefix, rateLimitPolicy: tightPolicy },
          user.id,
          peer3.id,
        ),
      429,
    );
    expect(Number(rateLimitError.headers?.['Retry-After'])).toBeGreaterThanOrEqual(1);
  });

  it('AC-5: paginates friends, requests, followers, and following cleanly via keyset cursors with zero private data leakage', async () => {
    const hub = await createTestUser('hub');
    const peers = await Promise.all([
      createTestUser('p1'),
      createTestUser('p2'),
      createTestUser('p3'),
      createTestUser('p4'),
      createTestUser('p5'),
    ]);

    // Make all 5 peers friends + followers + followed sequentially to exercise cursor ordering
    for (const peer of peers) {
      await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, hub.id, peer.id);
      await acceptFriendRequest({ db, redis, keyPrefix: runPrefix }, peer.id, hub.id);
      await followUser({ db, redis, keyPrefix: runPrefix }, peer.id, hub.id);
      await followUser({ db, redis, keyPrefix: runPrefix }, hub.id, peer.id);
    }

    async function collectAllPages(
      loader: (cursor?: string) => Promise<{
        items: Array<{ user: { id: string } }>;
        nextCursor: string | null;
      }>,
    ): Promise<string[]> {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await loader(cursor);
        for (const item of page.items) {
          seen.push(item.user.id);
          // Strictly assert no private email key exists on serialized public user cards
          expect(Object.keys(item.user)).not.toContain('email');
          expect(Object.keys(item.user)).not.toContain('emailVerified');
        }
        if (!page.nextCursor) {
          break;
        }
        cursor = page.nextCursor;
      }
      return seen;
    }

    const expectedIds = peers.map((p) => p.id).sort();

    const paginatedFriends = await collectAllPages((cursor) =>
      listUserFriends(db, hub.id, { cursor, limit: 2, viewerId: hub.id }),
    );
    expect(paginatedFriends).toHaveLength(5);
    expect(new Set(paginatedFriends).size).toBe(5);
    expect([...paginatedFriends].sort()).toEqual(expectedIds);

    const paginatedFollowers = await collectAllPages((cursor) =>
      listUserFollowers(db, hub.id, { cursor, limit: 2, viewerId: null }),
    );
    expect(paginatedFollowers).toHaveLength(5);
    expect(new Set(paginatedFollowers).size).toBe(5);
    expect([...paginatedFollowers].sort()).toEqual(expectedIds);

    const paginatedFollowing = await collectAllPages((cursor) =>
      listUserFollowing(db, hub.id, { cursor, limit: 2, viewerId: hub.id }),
    );
    expect(paginatedFollowing).toHaveLength(5);
    expect(new Set(paginatedFollowing).size).toBe(5);
    expect([...paginatedFollowing].sort()).toEqual(expectedIds);

    // Pending requests pagination & counts
    const pendingIn1 = await createTestUser('in1');
    const pendingIn2 = await createTestUser('in2');
    const pendingOut1 = await createTestUser('out1');
    await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, pendingIn1.id, hub.id);
    await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, pendingIn2.id, hub.id);
    await sendFriendRequest({ db, redis, keyPrefix: runPrefix }, hub.id, pendingOut1.id);

    const incomingPage1 = await listPendingFriendRequests(db, hub.id, {
      direction: 'incoming',
      limit: 1,
    });
    expect(incomingPage1.counts).toEqual({ incoming: 2, outgoing: 1 });
    expect(incomingPage1.items).toHaveLength(1);
    expect(incomingPage1.nextCursor).not.toBeNull();

    const incomingPage2 = await listPendingFriendRequests(db, hub.id, {
      direction: 'incoming',
      limit: 1,
      cursor: incomingPage1.nextCursor ?? undefined,
    });
    expect(incomingPage2.items).toHaveLength(1);
    expect(incomingPage2.nextCursor).toBeNull();
    expect(incomingPage1.items[0]?.user.id).not.toBe(incomingPage2.items[0]?.user.id);

    // Verify batched relationship map and helper functions
    const relMap = await getViewerRelationshipsMap(db, hub.id, [
      peers[0]!.id,
      pendingIn1.id,
      pendingOut1.id,
      hub.id,
    ]);
    expect(relMap.get(peers[0]!.id)).toMatchObject({
      friendshipStatus: 'FRIENDS',
      isFollowing: true,
      isFollowedBy: true,
    });
    expect(relMap.get(pendingIn1.id)?.friendshipStatus).toBe('PENDING_INCOMING');
    expect(relMap.get(pendingOut1.id)?.friendshipStatus).toBe('PENDING_OUTGOING');
    expect(relMap.get(hub.id)?.friendshipStatus).toBe('SELF');
    expect((await getAcceptedFriendIds(db, hub.id)).sort()).toEqual(expectedIds);
  });
});
