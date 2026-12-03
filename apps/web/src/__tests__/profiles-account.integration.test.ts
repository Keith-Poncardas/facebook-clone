import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  comments,
  conversationParticipants,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  mediaAssets,
  messages,
  migrateDb,
  posts,
  sessions,
  users,
} from '@repo/db';
import {
  AppError,
  REDIS_CHANNELS,
  type RealtimeDisconnectEvent,
  type RealtimeEvictEvent,
} from '@repo/shared';
import {
  closeRedisClients,
  createRedisClient,
  createRedisSubscriber,
  subscribeRealtimeEvent,
} from '@repo/shared/server';
import { toNextJsHandler } from 'better-auth/next-js';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteUserAccountHybrid } from '@/lib/account-deletion';
import {
  changeAccountPassword,
  updateAccountAvatar,
  updateAccountProfile,
} from '@/lib/account-settings';
import { createAuth } from '@/lib/auth';
import { requireApiSession } from '@/lib/auth-guards';
import { createAuthRouteHandlers } from '@/lib/auth-route-handler';
import { getPublicProfileByUsername } from '@/lib/profiles';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for profiles/account integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for profiles/account integration tests.');
}

const runId = randomUUID().slice(0, 8);
const runPrefix = `p2s4_test:${runId}:`;
const testAuthUrl = 'http://localhost:3000';
const testSecret = 'integration_test_secret_at_least_32_characters_long_1234';

function extractCookieHeader(response: Response): string {
  const headersWithGetSetCookie = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const rawSetCookies = headersWithGetSetCookie.getSetCookie
    ? headersWithGetSetCookie.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''].filter(Boolean);

  return rawSetCookies
    .map((cookie) => cookie.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair))
    .join('; ');
}

describe('Live PostgreSQL + Redis profiles, settings & Hybrid Account Deletion integration tests', () => {
  const { db, close } = createDb({ connectionUrl: TEST_DATABASE_URL });
  const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
  const subscriber = createRedisSubscriber({ url: TEST_REDIS_URL, lazyConnect: true });

  const auth = createAuth({
    db,
    redis,
    env: {
      BETTER_AUTH_SECRET: testSecret,
      BETTER_AUTH_URL: testAuthUrl,
    },
    trustedOrigins: [testAuthUrl],
    redisKeyPrefix: runPrefix,
    enableNextCookies: false,
  });

  const { POST: authPost } = createAuthRouteHandlers({
    getHandlers: () => toNextJsHandler(auth),
    getRedis: () => redis,
    rateLimitOptions: { keyPrefix: runPrefix },
  });

  const createdUserIds: string[] = [];
  const createdConversationIds: string[] = [];

  async function registerUser(tag: string, password = 'InitialPassword123!') {
    const username = `${tag}_${runId}`;
    const email = `${username}@example.com`;
    const res = await authPost(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.88',
        },
        body: JSON.stringify({
          name: `User ${tag}`,
          username,
          email,
          password,
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } };
    createdUserIds.push(body.user.id);
    return {
      id: body.user.id,
      username,
      email,
      password,
      cookie: extractCookieHeader(res),
    };
  }

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL });
    await redis.connect();
    await subscriber.connect();
  });

  afterAll(async () => {
    try {
      for (const convId of createdConversationIds) {
        await db.delete(conversations).where(eq(conversations.id, convId));
      }
      for (const userId of createdUserIds) {
        await db.delete(comments).where(eq(comments.authorId, userId));
        await db.delete(users).where(eq(users.id, userId));
      }
      const keys = await redis.keys(`${runPrefix}*`);
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } finally {
      await closeRedisClients();
      await close();
    }
  });

  it('enforces safe public profile projection, 30-day username cooldown, avatar ownership/cleanup, password change, and Hybrid Account Deletion', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');
    const carol = await registerUser('carol');

    // 1. Safe public profile lookup excludes private email and returns counts
    const initialProfile = await getPublicProfileByUsername(alice.username, {
      db,
      redis,
      keyPrefix: runPrefix,
    });
    expect(initialProfile).not.toBeNull();
    expect(initialProfile?.username).toBe(alice.username);
    expect(initialProfile).not.toHaveProperty('email');
    expect(initialProfile?.counts).toEqual({
      friends: 0,
      followers: 0,
      following: 0,
      publicPosts: 0,
    });

    // 2. Profile + username update -> old handle returns null, second change within 30 days returns 429
    const renamedHandle = `alice_new_${runId}`;
    const updatedProfile = await updateAccountProfile(
      { db, redis, keyPrefix: runPrefix },
      alice.id,
      {
        name: 'Alice Renamed',
        username: renamedHandle,
        bio: 'Updated public bio',
      },
    );
    expect(updatedProfile.user.username).toBe(renamedHandle);
    expect(updatedProfile.user.nextUsernameChangeAt).not.toBeNull();

    // Old username immediately returns null (404)
    expect(
      await getPublicProfileByUsername(alice.username, { db, redis, keyPrefix: runPrefix }),
    ).toBeNull();

    // New username resolves cleanly with updated bio
    const newProfile = await getPublicProfileByUsername(renamedHandle, {
      db,
      redis,
      keyPrefix: runPrefix,
    });
    expect(newProfile?.name).toBe('Alice Renamed');
    expect(newProfile?.bio).toBe('Updated public bio');

    // Redis session cache reflects renamed handle immediately
    const activeAfterRename = await requireApiSession(new Headers({ cookie: alice.cookie }), auth);
    expect(activeAfterRename.user.username).toBe(renamedHandle);
    expect(activeAfterRename.user.name).toBe('Alice Renamed');

    // Second username change within 30 days -> 429 cooldown
    await expect(
      updateAccountProfile({ db, redis, keyPrefix: runPrefix }, alice.id, {
        username: `alice_third_${runId}`,
      }),
    ).rejects.toMatchObject({ statusCode: 429 });

    // 3. Avatar upload ownership enforcement, replacement, and old Cloudinary deletion trigger
    const [avatar1] = await db
      .insert(mediaAssets)
      .values({
        id: generateUuidV7(),
        ownerId: alice.id,
        purpose: 'AVATAR',
        cloudinaryPublicId: `socialbook/avatars/${runId}_av1`,
        secureUrl: `https://res.cloudinary.com/demo/image/upload/${runId}_av1.png`,
        mimeType: 'image/png',
        byteSize: 1024,
      })
      .returning();
    const [avatar2] = await db
      .insert(mediaAssets)
      .values({
        id: generateUuidV7(),
        ownerId: alice.id,
        purpose: 'AVATAR',
        cloudinaryPublicId: `socialbook/avatars/${runId}_av2`,
        secureUrl: `https://res.cloudinary.com/demo/image/upload/${runId}_av2.png`,
        mimeType: 'image/png',
        byteSize: 1024,
      })
      .returning();

    const deleteImageSpy = vi.fn(async () => ({ ok: true }));

    // Bob cannot hijack Alice's avatar -> 403
    await expect(
      updateAccountAvatar(
        { db, redis, keyPrefix: runPrefix, deleteImage: deleteImageSpy },
        bob.id,
        avatar1!.id,
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Alice sets avatar1 then replaces with avatar2 -> avatar1 deleted from DB & Cloudinary callback invoked
    await updateAccountAvatar(
      { db, redis, keyPrefix: runPrefix, deleteImage: deleteImageSpy },
      alice.id,
      avatar1!.id,
    );
    const replacedAvatar = await updateAccountAvatar(
      { db, redis, keyPrefix: runPrefix, deleteImage: deleteImageSpy },
      alice.id,
      avatar2!.id,
    );
    expect(replacedAvatar.image).toBe(avatar2!.secureUrl);
    expect(deleteImageSpy).toHaveBeenCalledWith(avatar1!.cloudinaryPublicId);

    // 4. Password change verifies current password and allows sign-in with new password
    const newPassword = 'UpdatedStrongPassword456!';
    await expect(
      changeAccountPassword(
        { db, redis, keyPrefix: runPrefix },
        {
          userId: alice.id,
          currentSessionId: activeAfterRename.session.id,
          currentPassword: 'WrongPassword999!',
          newPassword,
        },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });

    await changeAccountPassword(
      { db, redis, keyPrefix: runPrefix },
      {
        userId: alice.id,
        currentSessionId: activeAfterRename.session.id,
        currentPassword: alice.password,
        newPassword,
      },
    );

    const signInNewPwRes = await authPost(
      new Request(`${testAuthUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.89',
        },
        body: JSON.stringify({
          email: alice.email,
          password: newPassword,
        }),
      }),
    );
    expect(signInNewPwRes.status).toBe(200);

    // 5. Seed rich graph for Hybrid Account Deletion (posts, media, nested comments, groups, DMs)
    const [alicePost] = await db
      .insert(posts)
      .values({ authorId: alice.id, content: 'Alice post to delete', visibility: 'PUBLIC' })
      .returning();
    await db.insert(mediaAssets).values({
      id: generateUuidV7(),
      ownerId: alice.id,
      purpose: 'POST_IMAGE',
      attachedPostId: alicePost!.id,
      displayOrder: 0,
      cloudinaryPublicId: `socialbook/posts/${runId}_post_img`,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${runId}_post_img.jpg`,
      mimeType: 'image/jpeg',
      byteSize: 2048,
    });

    const [bobPost] = await db
      .insert(posts)
      .values({ authorId: bob.id, content: 'Bob post stays', visibility: 'PUBLIC' })
      .returning();

    // Leaf comment by Alice (should be HARD deleted)
    const [aliceLeafComment] = await db
      .insert(comments)
      .values({ postId: bobPost!.id, authorId: alice.id, depth: 1, content: 'Leaf comment' })
      .returning();

    // Self-branch by Alice (L1 + L2 both by Alice -> BOTH should be HARD deleted bottom-up!)
    const [aliceSelfRoot] = await db
      .insert(comments)
      .values({ postId: bobPost!.id, authorId: alice.id, depth: 1, content: 'Self root' })
      .returning();
    await db.insert(comments).values({
      postId: bobPost!.id,
      authorId: alice.id,
      parentCommentId: aliceSelfRoot!.id,
      rootCommentId: aliceSelfRoot!.id,
      depth: 2,
      content: 'Self child leaf',
    });

    // Parent comment by Alice WITH Bob's reply (should be ANONYMIZED, Bob's reply preserved!)
    const [aliceParentWithReply] = await db
      .insert(comments)
      .values({ postId: bobPost!.id, authorId: alice.id, depth: 1, content: 'Parent with reply' })
      .returning();
    const [bobReply] = await db
      .insert(comments)
      .values({
        postId: bobPost!.id,
        authorId: bob.id,
        parentCommentId: aliceParentWithReply!.id,
        rootCommentId: aliceParentWithReply!.id,
        depth: 2,
        content: 'Bob reply stays',
      })
      .returning();

    // Shared group chat: Alice (ADMIN), Bob (MEMBER, joined earlier), Carol (MEMBER, joined later)
    const [groupShared] = await db
      .insert(conversations)
      .values({ type: 'GROUP', name: 'Shared Group', createdById: alice.id })
      .returning();
    createdConversationIds.push(groupShared!.id);
    await db.insert(conversationParticipants).values([
      {
        conversationId: groupShared!.id,
        userId: alice.id,
        role: 'ADMIN',
        joinedAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        conversationId: groupShared!.id,
        userId: bob.id,
        role: 'MEMBER',
        joinedAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        conversationId: groupShared!.id,
        userId: carol.id,
        role: 'MEMBER',
        joinedAt: new Date('2026-01-03T00:00:00Z'),
      },
    ]);
    const [aliceGroupMsg] = await db
      .insert(messages)
      .values({
        conversationId: groupShared!.id,
        senderId: alice.id,
        body: 'Hello group before deletion',
      })
      .returning();

    // Solo group chat (should be deleted when Alice leaves)
    const [groupSolo] = await db
      .insert(conversations)
      .values({ type: 'GROUP', name: 'Solo Group', createdById: alice.id })
      .returning();
    await db.insert(conversationParticipants).values({
      conversationId: groupSolo!.id,
      userId: alice.id,
      role: 'ADMIN',
    });

    // Shared DM between Alice and Bob (should stay, message sender anonymized to NULL)
    const [lowId, highId] = alice.id < bob.id ? [alice.id, bob.id] : [bob.id, alice.id];
    const [dmShared] = await db
      .insert(conversations)
      .values({ type: 'DIRECT', directPairKey: `${lowId}:${highId}`, createdById: alice.id })
      .returning();
    createdConversationIds.push(dmShared!.id);
    await db.insert(conversationParticipants).values([
      { conversationId: dmShared!.id, userId: alice.id, role: 'MEMBER' },
      { conversationId: dmShared!.id, userId: bob.id, role: 'MEMBER' },
    ]);
    const [aliceDmMsg] = await db
      .insert(messages)
      .values({
        conversationId: dmShared!.id,
        senderId: alice.id,
        body: 'Direct message stays as Deleted User',
      })
      .returning();

    // Reject account deletion with wrong password -> 403
    const deleteAssetsSpy = vi.fn(async (ids: readonly string[]) => ({
      deleted: [...ids],
      failed: [],
    }));
    await expect(
      deleteUserAccountHybrid(
        { db, redis, keyPrefix: runPrefix, deleteAssets: deleteAssetsSpy },
        {
          userId: alice.id,
          sessionCreatedAt: activeAfterRename.session.createdAt,
          confirmText: 'DELETE',
          currentPassword: 'WrongPassword!',
        },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Subscribe to live Redis Pub/Sub control channels BEFORE running Hybrid Delete
    const evictReceived = new Promise<RealtimeEvictEvent>((resolve) => {
      void subscribeRealtimeEvent(subscriber, REDIS_CHANNELS.CONTROL_EVICT, (event) => {
        if (event.userId === alice.id && event.conversationId === groupShared!.id) {
          resolve(event);
        }
      });
    });
    const disconnectReceived = new Promise<RealtimeDisconnectEvent>((resolve) => {
      void subscribeRealtimeEvent(subscriber, REDIS_CHANNELS.CONTROL_DISCONNECT, (event) => {
        if (event.userId === alice.id) {
          resolve(event);
        }
      });
    });

    // Give Redis subscriptions a brief moment to register
    await new Promise((r) => setTimeout(r, 250));

    // Execute Hybrid Delete + Anonymize with valid newPassword
    const deletionResult = await deleteUserAccountHybrid(
      { db, redis, keyPrefix: runPrefix, deleteAssets: deleteAssetsSpy },
      {
        userId: alice.id,
        sessionCreatedAt: activeAfterRename.session.createdAt,
        confirmText: 'DELETE',
        currentPassword: newPassword,
      },
    );

    expect(deletionResult.deleted).toBe(true);
    expect(deletionResult.collectedPublicIds).toHaveLength(2);
    expect(deleteAssetsSpy).toHaveBeenCalledTimes(1);

    // Verify Redis Pub/Sub control events arrived live
    const [evictEvent, disconnectEvent] = await Promise.all([
      evictReceived,
      disconnectReceived,
    ]);
    expect(evictEvent).toEqual({
      userId: alice.id,
      conversationId: groupShared!.id,
      reason: 'deleted',
    });
    expect(disconnectEvent).toEqual({
      userId: alice.id,
      reason: 'account_deleted',
    });

    // Verify user & sessions deleted, and active cookie is immediately unauthorized (401)
    expect(await db.select().from(users).where(eq(users.id, alice.id))).toHaveLength(0);
    expect(await db.select().from(sessions).where(eq(sessions.userId, alice.id))).toHaveLength(0);
    let sessionErr: unknown;
    try {
      await requireApiSession(new Headers({ cookie: alice.cookie }), auth);
    } catch (error) {
      sessionErr = error;
    }
    expect(sessionErr).toBeInstanceOf(AppError);
    expect((sessionErr as AppError).statusCode).toBe(401);

    // Verify Alice's post was hard-deleted
    expect(await db.select().from(posts).where(eq(posts.id, alicePost!.id))).toHaveLength(0);

    // Verify leaf comment & self-branch were hard-deleted
    expect(
      await db.select().from(comments).where(eq(comments.id, aliceLeafComment!.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(comments).where(eq(comments.id, aliceSelfRoot!.id)),
    ).toHaveLength(0);

    // Verify parent comment with Bob's reply was anonymized & Bob's reply preserved
    const [anonParent] = await db
      .select()
      .from(comments)
      .where(eq(comments.id, aliceParentWithReply!.id));
    expect(anonParent).toBeDefined();
    expect(anonParent?.authorId).toBeNull();
    expect(anonParent?.content).toBeNull();
    expect(anonParent?.deletedAt).not.toBeNull();
    expect(await db.select().from(comments).where(eq(comments.id, bobReply!.id))).toHaveLength(1);

    // Verify shared group promoted Bob (oldest remaining member) to ADMIN, Carol stays MEMBER
    const remainingGroupMembers = await db
      .select()
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, groupShared!.id));
    expect(remainingGroupMembers).toHaveLength(2);
    expect(remainingGroupMembers.find((m) => m.userId === bob.id)?.role).toBe('ADMIN');
    expect(remainingGroupMembers.find((m) => m.userId === carol.id)?.role).toBe('MEMBER');

    // Verify solo group was deleted
    expect(
      await db.select().from(conversations).where(eq(conversations.id, groupSolo!.id)),
    ).toHaveLength(0);

    // Verify sent chat messages retained text with senderId = NULL
    const [keptGroupMsg] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, aliceGroupMsg!.id));
    expect(keptGroupMsg?.body).toBe('Hello group before deletion');
    expect(keptGroupMsg?.senderId).toBeNull();

    const [keptDmMsg] = await db.select().from(messages).where(eq(messages.id, aliceDmMsg!.id));
    expect(keptDmMsg?.body).toBe('Direct message stays as Deleted User');
    expect(keptDmMsg?.senderId).toBeNull();
  });
});
