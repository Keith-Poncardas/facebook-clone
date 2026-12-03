import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDb,
  eq,
  generateUuidV7,
  inArray,
  mediaAssets,
  migrateDb,
  posts,
  users,
} from '@repo/db';
import { AppError, REDIS_KEYS } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { followUser } from '@/lib/follows';
import { acceptFriendRequest, sendFriendRequest } from '@/lib/friendships';
import {
  createPost,
  deletePost,
  getPostByIdForViewer,
  listUserPosts,
  updatePost,
} from '@/lib/posts';
import { getPublicProfileByUsername } from '@/lib/profiles';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for posts integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for posts integration tests.');
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `test:p3s2:${runId}:`;

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];

async function seedUser(suffix: string) {
  const id = generateUuidV7();
  const username = `p3s2_${suffix}_${runId}`.slice(0, 30);
  const [inserted] = await db
    .insert(users)
    .values({
      id,
      name: `User ${suffix}`,
      email: `${username}@example.com`,
      username,
    })
    .returning();
  createdUserIds.push(id);
  return inserted!;
}

async function seedMediaAsset(
  ownerId: string,
  suffix: string,
  purpose: 'POST_IMAGE' | 'AVATAR' = 'POST_IMAGE',
) {
  const id = generateUuidV7();
  const publicId = `socialbook/posts/${ownerId}/${runId}_${suffix}`;
  const [inserted] = await db
    .insert(mediaAssets)
    .values({
      id,
      ownerId,
      purpose,
      cloudinaryPublicId: publicId,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${publicId}.jpg`,
      mimeType: 'image/jpeg',
      byteSize: 2048,
      width: 800,
      height: 600,
    })
    .returning();
  return inserted!;
}

beforeAll(async () => {
  await migrateDb({ connectionUrl: TEST_DATABASE_URL });
  await redis.connect();
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await redis.quit();
  await closeRedisClients();
  await closeDb();
});

describe('Posts CRUD, media ownership, visibility, cleanup & pagination integration (P3-S2)', () => {
  it('enforces strict PUBLIC / FRIENDS / ONLY_ME visibility across author, accepted friend, one-way follower, and anonymous visitors', async () => {
    const author = await seedUser('author');
    const friend = await seedUser('friend');
    const followerOnly = await seedUser('follow');
    const stranger = await seedUser('strang');

    // Establish accepted friendship with `friend` and one-way follow with `followerOnly`
    await sendFriendRequest({ db, redis, keyPrefix }, author.id, friend.id);
    await acceptFriendRequest({ db, redis, keyPrefix }, friend.id, author.id);
    await followUser({ db, redis, keyPrefix }, followerOnly.id, author.id);

    const publicPost = await createPost(
      { db, redis, keyPrefix },
      author.id,
      { content: 'Public announcement', visibility: 'PUBLIC' },
    );
    const friendsPost = await createPost(
      { db, redis, keyPrefix },
      author.id,
      { content: 'Friends only update', visibility: 'FRIENDS' },
    );
    const onlyMePost = await createPost(
      { db, redis, keyPrefix },
      author.id,
      { content: 'Private journal note', visibility: 'ONLY_ME' },
    );

    // Author sees all 3
    const ownerTimeline = await listUserPosts({ db }, author.username, author.id, { limit: 10 });
    expect(ownerTimeline.items.map((p) => p.id).sort()).toEqual(
      [publicPost.id, friendsPost.id, onlyMePost.id].sort(),
    );
    expect((await getPostByIdForViewer({ db }, onlyMePost.id, author.id))?.id).toBe(onlyMePost.id);

    // Accepted friend sees PUBLIC + FRIENDS only (never ONLY_ME)
    const friendTimeline = await listUserPosts({ db }, author.username, friend.id, { limit: 10 });
    expect(friendTimeline.items.map((p) => p.id).sort()).toEqual(
      [publicPost.id, friendsPost.id].sort(),
    );
    expect((await getPostByIdForViewer({ db }, friendsPost.id, friend.id))?.id).toBe(
      friendsPost.id,
    );
    expect(await getPostByIdForViewer({ db }, onlyMePost.id, friend.id)).toBeNull();

    // One-way follower (NOT friend) sees PUBLIC only — proves following never grants FRIENDS visibility
    const followerTimeline = await listUserPosts({ db }, author.username, followerOnly.id, {
      limit: 10,
    });
    expect(followerTimeline.items.map((p) => p.id)).toEqual([publicPost.id]);
    expect(await getPostByIdForViewer({ db }, friendsPost.id, followerOnly.id)).toBeNull();
    expect(await getPostByIdForViewer({ db }, onlyMePost.id, followerOnly.id)).toBeNull();

    // Stranger & unauthenticated visitor see PUBLIC only
    const strangerTimeline = await listUserPosts({ db }, author.username, stranger.id, {
      limit: 10,
    });
    expect(strangerTimeline.items.map((p) => p.id)).toEqual([publicPost.id]);

    const anonTimeline = await listUserPosts({ db }, author.username, null, { limit: 10 });
    expect(anonTimeline.items.map((p) => p.id)).toEqual([publicPost.id]);
    expect(await getPostByIdForViewer({ db }, friendsPost.id, null)).toBeNull();
    expect(await getPostByIdForViewer({ db }, onlyMePost.id, null)).toBeNull();

    // Safe public author projection check (no email leaked)
    expect('email' in (anonTimeline.items[0]!.author as unknown as Record<string, unknown>)).toBe(
      false,
    );
  });

  it('rejects foreign media_assets (403), AVATAR purpose (400), already-attached assets (409), and non-author edit/delete (403)', async () => {
    const owner = await seedUser('mown');
    const intruder = await seedUser('mintr');

    const ownerAsset = await seedMediaAsset(owner.id, 'own1', 'POST_IMAGE');
    const ownerAvatar = await seedMediaAsset(owner.id, 'av1', 'AVATAR');
    const intruderAsset = await seedMediaAsset(intruder.id, 'intr1', 'POST_IMAGE');

    // Intruder trying to attach owner's asset -> 403
    await expect(
      createPost({ db, redis, keyPrefix }, intruder.id, {
        content: 'Stealing photo',
        mediaAssetIds: [ownerAsset.id],
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Owner trying to attach AVATAR to post -> 400
    await expect(
      createPost({ db, redis, keyPrefix }, owner.id, {
        content: 'Wrong purpose',
        mediaAssetIds: [ownerAvatar.id],
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Valid post creation with ownerAsset
    const created = await createPost({ db, redis, keyPrefix }, owner.id, {
      content: 'My photo',
      mediaAssetIds: [ownerAsset.id],
    });
    expect(created.media).toHaveLength(1);
    expect(created.media[0]!.id).toBe(ownerAsset.id);

    // Reusing already-attached asset in a second post -> 409
    await expect(
      createPost({ db, redis, keyPrefix }, owner.id, {
        content: 'Duplicate attach',
        mediaAssetIds: [ownerAsset.id],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Non-author edit and delete -> 403
    await expect(
      updatePost({ db, redis, keyPrefix }, intruder.id, created.id, {
        content: 'Unauthorized edit',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      deletePost({ db, redis, keyPrefix }, intruder.id, created.id),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Author trying to attach intruder's asset on PATCH -> 403
    await expect(
      updatePost({ db, redis, keyPrefix }, owner.id, created.id, {
        mediaAssetIds: [intruderAsset.id],
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('reorders and removes images on edit, deletes post + triggers best-effort Cloudinary cleanup, and invalidates profile cache', async () => {
    const author = await seedUser('clean');
    const img1 = await seedMediaAsset(author.id, 'c1');
    const img2 = await seedMediaAsset(author.id, 'c2');
    const img3 = await seedMediaAsset(author.id, 'c3');

    const deleteAssetsMock = vi.fn(async (publicIds: readonly string[]) => ({
      deleted: [...publicIds],
      failed: [],
    }));

    // Warm profile cache before publishing
    const beforeProfile = await getPublicProfileByUsername(author.username, {
      db,
      redis,
      keyPrefix,
    });
    expect(beforeProfile?.counts.publicPosts).toBe(0);

    const created = await createPost(
      { db, redis, keyPrefix, deleteAssets: deleteAssetsMock },
      author.id,
      {
        content: 'Initial gallery',
        visibility: 'PUBLIC',
        mediaAssetIds: [img1.id, img2.id, img3.id],
      },
    );
    expect(created.media.map((m) => m.id)).toEqual([img1.id, img2.id, img3.id]);

    // Cache must have been invalidated by PUBLIC post creation
    const cachedAfterCreate = await redis.get(
      `${keyPrefix}${REDIS_KEYS.profileCache(author.username)}`,
    );
    expect(cachedAfterCreate).toBeNull();

    // Re-warm cache and verify count is now 1
    const afterCreateProfile = await getPublicProfileByUsername(author.username, {
      db,
      redis,
      keyPrefix,
    });
    expect(afterCreateProfile?.counts.publicPosts).toBe(1);

    // Edit post: reorder [img3, img1], drop img2, change visibility PUBLIC -> FRIENDS
    const edited = await updatePost(
      { db, redis, keyPrefix, deleteAssets: deleteAssetsMock },
      author.id,
      created.id,
      {
        content: 'Updated gallery',
        visibility: 'FRIENDS',
        mediaAssetIds: [img3.id, img1.id],
      },
    );

    expect(edited.content).toBe('Updated gallery');
    expect(edited.visibility).toBe('FRIENDS');
    expect(edited.editedAt).not.toBeNull();
    expect(edited.media.map((m) => m.id)).toEqual([img3.id, img1.id]);
    expect(edited.media.map((m) => m.displayOrder)).toEqual([0, 1]);

    // Dropped img2 deleted from DB and sent to Cloudinary best-effort cleanup
    const remainingImg2 = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, img2.id));
    expect(remainingImg2).toHaveLength(0);
    expect(deleteAssetsMock).toHaveBeenCalledTimes(1);
    expect(deleteAssetsMock).toHaveBeenCalledWith([img2.cloudinaryPublicId]);

    // Profile cache invalidated because visibility changed from PUBLIC -> FRIENDS
    const cachedAfterEdit = await redis.get(
      `${keyPrefix}${REDIS_KEYS.profileCache(author.username)}`,
    );
    expect(cachedAfterEdit).toBeNull();

    // Prevent stripping both text and images on edit
    await expect(
      updatePost({ db, redis, keyPrefix, deleteAssets: deleteAssetsMock }, author.id, created.id, {
        content: '   ',
        mediaAssetIds: [],
      }),
    ).rejects.toBeInstanceOf(AppError);

    // Delete post: deletes DB rows + triggers Cloudinary cleanup for remaining [img3, img1]
    const deleted = await deletePost(
      { db, redis, keyPrefix, deleteAssets: deleteAssetsMock },
      author.id,
      created.id,
    );
    expect(deleted.deleted).toBe(true);
    expect(deleted.removedPublicIds.sort()).toEqual(
      [img1.cloudinaryPublicId, img3.cloudinaryPublicId].sort(),
    );
    expect(deleteAssetsMock).toHaveBeenCalledTimes(2);

    const remainingPost = await db.select().from(posts).where(eq(posts.id, created.id));
    expect(remainingPost).toHaveLength(0);
    const remainingMedia = await db
      .select()
      .from(mediaAssets)
      .where(inArray(mediaAssets.id, [img1.id, img3.id]));
    expect(remainingMedia).toHaveLength(0);
  });

  it('paginates profile timeline across cursor pages with zero duplicate or skipped posts', async () => {
    const author = await seedUser('pager');
    const createdIds: string[] = [];

    for (let i = 1; i <= 5; i += 1) {
      const p = await createPost({ db, redis, keyPrefix }, author.id, {
        content: `Post #${i}`,
        visibility: 'PUBLIC',
      });
      createdIds.push(p.id);
    }

    const page1 = await listUserPosts({ db }, author.username, null, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listUserPosts({ db }, author.username, null, {
      limit: 2,
      cursor: page1.nextCursor!,
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).not.toBeNull();

    const page3 = await listUserPosts({ db }, author.username, null, {
      limit: 2,
      cursor: page2.nextCursor!,
    });
    expect(page3.items).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();

    const allFetchedIds = [...page1.items, ...page2.items, ...page3.items].map((p) => p.id);
    expect(new Set(allFetchedIds).size).toBe(5);
    expect(allFetchedIds.sort()).toEqual([...createdIds].sort());
  });
});
