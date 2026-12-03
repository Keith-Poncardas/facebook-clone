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
import { AppError } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { followUser } from '@/lib/follows';
import { acceptFriendRequest, sendFriendRequest } from '@/lib/friendships';
import {
  createPost,
  deletePost,
  getPostByIdForViewer,
  hydratePosts,
  likePost,
  listNewsfeedPosts,
  sharePost,
  unlikePost,
  updatePost,
} from '@/lib/posts';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P3-S3 integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for P3-S3 integration tests.');
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `test:p3s3:${runId}:`;

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];

async function seedUser(suffix: string) {
  const id = generateUuidV7();
  const username = `p3s3_${suffix}_${runId}`.slice(0, 30);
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

async function seedMediaAsset(ownerId: string, suffix: string) {
  const id = generateUuidV7();
  const [inserted] = await db
    .insert(mediaAssets)
    .values({
      id,
      ownerId,
      purpose: 'POST_IMAGE',
      cloudinaryPublicId: `socialbook/posts/${ownerId}/${runId}_${suffix}`,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${runId}_${suffix}.jpg`,
      mimeType: 'image/jpeg',
      byteSize: 2048,
      width: 640,
      height: 480,
    })
    .returning();
  return inserted!;
}

describe('P3-S3 newsfeed, post likes & in-app shares integration (PostgreSQL + Redis)', () => {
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

  it('composes newsfeed with strict visibility rules, dual friend+follow dedup, and lossless cursor pagination', async () => {
    const viewer = await seedUser('viewer');
    const friend = await seedUser('friend');
    const followedOnly = await seedUser('follow');
    const friendAndFollowed = await seedUser('both');
    const pendingUser = await seedUser('pending');
    const stranger = await seedUser('stranger');

    const deps = { db, redis, keyPrefix };

    // Friendships & Follows setup
    await sendFriendRequest(deps, viewer.id, friend.id);
    await acceptFriendRequest(deps, friend.id, viewer.id);

    await followUser(deps, viewer.id, followedOnly.id);

    // Both accepted friend AND followed (must never duplicate posts in feed)
    await sendFriendRequest(deps, viewer.id, friendAndFollowed.id);
    await acceptFriendRequest(deps, friendAndFollowed.id, viewer.id);
    await followUser(deps, viewer.id, friendAndFollowed.id);

    // Pending friend request (must NOT grant access to FRIENDS posts)
    await sendFriendRequest(deps, viewer.id, pendingUser.id);

    // Create posts across all roles and visibilities
    const ownOnlyMe = await createPost(deps, viewer.id, { content: 'Own ONLY_ME', visibility: 'ONLY_ME' });
    const ownFriends = await createPost(deps, viewer.id, { content: 'Own FRIENDS', visibility: 'FRIENDS' });
    const ownPublic = await createPost(deps, viewer.id, { content: 'Own PUBLIC', visibility: 'PUBLIC' });

    const friendPublic = await createPost(deps, friend.id, { content: 'Friend PUBLIC', visibility: 'PUBLIC' });
    const friendFriends = await createPost(deps, friend.id, { content: 'Friend FRIENDS', visibility: 'FRIENDS' });
    const friendOnlyMe = await createPost(deps, friend.id, { content: 'Friend ONLY_ME', visibility: 'ONLY_ME' });

    const followedPublic = await createPost(deps, followedOnly.id, { content: 'Followed PUBLIC', visibility: 'PUBLIC' });
    const followedFriends = await createPost(deps, followedOnly.id, { content: 'Followed FRIENDS', visibility: 'FRIENDS' });
    const followedOnlyMe = await createPost(deps, followedOnly.id, { content: 'Followed ONLY_ME', visibility: 'ONLY_ME' });

    const bothPublic = await createPost(deps, friendAndFollowed.id, { content: 'Both PUBLIC', visibility: 'PUBLIC' });
    const bothFriends = await createPost(deps, friendAndFollowed.id, { content: 'Both FRIENDS', visibility: 'FRIENDS' });
    const bothOnlyMe = await createPost(deps, friendAndFollowed.id, { content: 'Both ONLY_ME', visibility: 'ONLY_ME' });

    const pendingPublic = await createPost(deps, pendingUser.id, { content: 'Pending PUBLIC', visibility: 'PUBLIC' });
    const pendingFriends = await createPost(deps, pendingUser.id, { content: 'Pending FRIENDS', visibility: 'FRIENDS' });
    const strangerPublic = await createPost(deps, stranger.id, { content: 'Stranger PUBLIC', visibility: 'PUBLIC' });

    // Force identical timestamps on two posts to verify (created_at, id) tie-breaker stability
    const tieTimestamp = new Date('2026-12-02T06:00:00.123456Z');
    await db
      .update(posts)
      .set({ createdAt: tieTimestamp })
      .where(inArray(posts.id, [friendPublic.id, friendFriends.id]));

    // Paginate through the entire feed with limit=2
    const collectedIds: string[] = [];
    let cursor: string | undefined;
    let pages = 0;

    while (pages < 20) {
      pages += 1;
      const page = await listNewsfeedPosts({ db }, viewer.id, { limit: 2, cursor });
      for (const item of page.items) {
        collectedIds.push(item.id);
      }
      if (!page.nextCursor) {
        break;
      }
      cursor = page.nextCursor;
    }

    const expectedIncluded = [
      ownOnlyMe.id,
      ownFriends.id,
      ownPublic.id,
      friendPublic.id,
      friendFriends.id,
      followedPublic.id,
      bothPublic.id,
      bothFriends.id,
    ];
    const expectedExcluded = [
      friendOnlyMe.id,
      followedFriends.id,
      followedOnlyMe.id,
      bothOnlyMe.id,
      pendingPublic.id,
      pendingFriends.id,
      strangerPublic.id,
    ];

    // Zero duplicates across pages
    expect(new Set(collectedIds).size).toBe(collectedIds.length);
    expect(collectedIds).toHaveLength(expectedIncluded.length);
    expect(new Set(collectedIds)).toEqual(new Set(expectedIncluded));
    for (const excludedId of expectedExcluded) {
      expect(collectedIds).not.toContain(excludedId);
    }

    // Invalid cursor throws 400 Bad Request
    await expect(listNewsfeedPosts({ db }, viewer.id, { cursor: 'not-a-valid-cursor' })).rejects.toThrow(
      AppError,
    );
  });

  it('handles idempotent post likes/unlikes, authorization isolation, and constant batched hydration (zero N+1)', async () => {
    const author = await seedUser('like_author');
    const friend = await seedUser('like_friend');
    const stranger = await seedUser('like_stranger');
    const deps = { db, redis, keyPrefix };

    await sendFriendRequest(deps, author.id, friend.id);
    await acceptFriendRequest(deps, friend.id, author.id);

    const publicPost = await createPost(deps, author.id, { content: 'Likeable public', visibility: 'PUBLIC' });
    const friendsPost = await createPost(deps, author.id, { content: 'Likeable friends', visibility: 'FRIENDS' });
    const onlyMePost = await createPost(deps, author.id, { content: 'Private post', visibility: 'ONLY_ME' });

    // Idempotent like by stranger on PUBLIC post
    const firstLike = await likePost(deps, stranger.id, publicPost.id);
    expect(firstLike).toEqual({ postId: publicPost.id, liked: true, likesCount: 1 });
    const repeatLike = await likePost(deps, stranger.id, publicPost.id);
    expect(repeatLike).toEqual({ postId: publicPost.id, liked: true, likesCount: 1 });

    // Friend also likes PUBLIC post -> count becomes 2
    const friendLike = await likePost(deps, friend.id, publicPost.id);
    expect(friendLike).toEqual({ postId: publicPost.id, liked: true, likesCount: 2 });

    // Friend can like FRIENDS post, stranger gets 404 on FRIENDS and ONLY_ME
    expect(await likePost(deps, friend.id, friendsPost.id)).toEqual({
      postId: friendsPost.id,
      liked: true,
      likesCount: 1,
    });
    await expect(likePost(deps, stranger.id, friendsPost.id)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(likePost(deps, friend.id, onlyMePost.id)).rejects.toMatchObject({
      statusCode: 404,
    });

    // Idempotent unlike
    expect(await unlikePost(deps, stranger.id, publicPost.id)).toEqual({
      postId: publicPost.id,
      liked: false,
      likesCount: 1,
    });
    expect(await unlikePost(deps, stranger.id, publicPost.id)).toEqual({
      postId: publicPost.id,
      liked: false,
      likesCount: 1,
    });

    // Hydrated PostDto reflects viewerHasLiked accurately per viewer
    const asFriend = await getPostByIdForViewer({ db }, publicPost.id, friend.id);
    const asStranger = await getPostByIdForViewer({ db }, publicPost.id, stranger.id);
    const asAnon = await getPostByIdForViewer({ db }, publicPost.id, null);
    expect(asFriend?.viewerHasLiked).toBe(true);
    expect(asFriend?.counts.likes).toBe(1);
    expect(asStranger?.viewerHasLiked).toBe(false);
    expect(asAnon?.viewerHasLiked).toBe(false);

    // Zero N+1 verification: query count in hydratePosts stays constant between 1 post and 4 posts
    const extra1 = await createPost(deps, author.id, { content: 'Extra 1', visibility: 'PUBLIC' });
    const extra2 = await createPost(deps, author.id, { content: 'Extra 2', visibility: 'PUBLIC' });
    const rawRows = await db
      .select()
      .from(posts)
      .where(inArray(posts.id, [publicPost.id, friendsPost.id, extra1.id, extra2.id]));

    const selectSpy = vi.spyOn(db, 'select');
    await hydratePosts(db, rawRows.slice(0, 1), friend.id);
    const singlePostQueries = selectSpy.mock.calls.length;

    selectSpy.mockClear();
    await hydratePosts(db, rawRows, friend.id);
    const multiPostQueries = selectSpy.mock.calls.length;
    selectSpy.mockRestore();

    expect(multiPostQueries).toBe(singlePostQueries);
    expect(multiPostQueries).toBeLessThanOrEqual(7);
  });

  it('enforces PUBLIC-only reshares (403 on non-public), 1-level chain resolution, and "Post unavailable" on downgrade or delete', async () => {
    const author = await seedUser('share_author');
    const sharer = await seedUser('sharer');
    const secondSharer = await seedUser('sharer2');
    const deps = { db, redis, keyPrefix, deleteAssets: vi.fn(async () => ({ deleted: [], failed: [] })) };

    const media = await seedMediaAsset(author.id, 'share_img');
    const publicOriginal = await createPost(deps, author.id, {
      content: 'Original public post with image',
      visibility: 'PUBLIC',
      mediaAssetIds: [media.id],
    });
    const friendsOriginal = await createPost(deps, author.id, {
      content: 'Friends only original',
      visibility: 'FRIENDS',
    });
    const onlyMeOriginal = await createPost(deps, author.id, {
      content: 'Private original',
      visibility: 'ONLY_ME',
    });

    // Non-public reshare attempts MUST fail with 403 Forbidden (even for author)
    await expect(sharePost(deps, sharer.id, friendsOriginal.id, {})).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(sharePost(deps, author.id, friendsOriginal.id, {})).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(sharePost(deps, author.id, onlyMeOriginal.id, {})).rejects.toMatchObject({
      statusCode: 403,
    });

    // Quote-share PUBLIC post succeeds and hydrates embedded original post + media
    const quoteShare = await sharePost(deps, sharer.id, publicOriginal.id, {
      content: 'My commentary',
      visibility: 'PUBLIC',
    });
    expect(quoteShare.sharedOriginalPostId).toBe(publicOriginal.id);
    expect(quoteShare.originalSharesCount).toBe(1);
    expect(quoteShare.post.isShare).toBe(true);
    expect(quoteShare.post.sharedPostId).toBe(publicOriginal.id);
    expect(quoteShare.post.sharedPost).toMatchObject({
      status: 'AVAILABLE',
      post: {
        id: publicOriginal.id,
        content: 'Original public post with image',
        visibility: 'PUBLIC',
      },
    });
    if (quoteShare.post.sharedPost?.status === 'AVAILABLE') {
      expect(quoteShare.post.sharedPost.post.media).toHaveLength(1);
    }

    // Resharing a share resolves 1-level deep to the original PUBLIC post
    const chainedShare = await sharePost(deps, secondSharer.id, quoteShare.post.id, {
      content: null,
      visibility: 'PUBLIC',
    });
    expect(chainedShare.sharedOriginalPostId).toBe(publicOriginal.id);
    expect(chainedShare.originalSharesCount).toBe(2);
    expect(chainedShare.post.sharedPostId).toBe(publicOriginal.id);

    // Editing a share allows clearing commentary, rejects attaching images
    const editedShare = await updatePost(deps, sharer.id, quoteShare.post.id, {
      content: null,
      visibility: 'PUBLIC',
    });
    expect(editedShare.content).toBeNull();
    expect(editedShare.isShare).toBe(true);

    const sharerImg = await seedMediaAsset(sharer.id, 'sharer_img');
    await expect(
      updatePost(deps, sharer.id, quoteShare.post.id, { mediaAssetIds: [sharerImg.id] }),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Downgrading original from PUBLIC -> FRIENDS immediately yields UNAVAILABLE with stripped metadata
    await updatePost(deps, author.id, publicOriginal.id, { visibility: 'FRIENDS' });
    const afterDowngrade = await getPostByIdForViewer({ db }, quoteShare.post.id, secondSharer.id);
    expect(afterDowngrade?.isShare).toBe(true);
    expect(afterDowngrade?.sharedPostId).toBeNull();
    expect(afterDowngrade?.sharedPost).toEqual({ status: 'UNAVAILABLE' });
    expect(JSON.stringify(afterDowngrade)).not.toContain('Original public post with image');

    // Attempting to reshare the share while original is downgraded -> 403 Forbidden
    await expect(sharePost(deps, secondSharer.id, quoteShare.post.id, {})).rejects.toMatchObject({
      statusCode: 403,
    });

    // Restoring original back to PUBLIC restores embedded card automatically
    await updatePost(deps, author.id, publicOriginal.id, { visibility: 'PUBLIC' });
    const afterRestore = await getPostByIdForViewer({ db }, quoteShare.post.id, secondSharer.id);
    expect(afterRestore?.sharedPost?.status).toBe('AVAILABLE');

    // Hard-deleting original post sets shared_post_id = NULL via FK ON DELETE SET NULL -> UNAVAILABLE
    await deletePost(deps, author.id, publicOriginal.id);
    const [rawShareRow] = await db
      .select({ isShare: posts.isShare, sharedPostId: posts.sharedPostId })
      .from(posts)
      .where(eq(posts.id, quoteShare.post.id))
      .limit(1);
    expect(rawShareRow).toEqual({ isShare: true, sharedPostId: null });

    const afterDelete = await getPostByIdForViewer({ db }, quoteShare.post.id, secondSharer.id);
    expect(afterDelete?.isShare).toBe(true);
    expect(afterDelete?.sharedPostId).toBeNull();
    expect(afterDelete?.sharedPost).toEqual({ status: 'UNAVAILABLE' });

    // Attempting to reshare a share whose original was deleted -> 404 Not Found
    await expect(sharePost(deps, secondSharer.id, quoteShare.post.id, {})).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
