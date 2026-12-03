import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  accounts,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  inArray,
  mediaAssets,
  messages,
  migrateDb,
  sessions,
  stories,
  storyReactions,
  storyViews,
  users,
} from '@repo/db';
import { AppError } from '@repo/shared';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteUserAccountHybrid } from '@/lib/account-deletion';
import { followUser } from '@/lib/follows';
import { acceptFriendRequest, sendFriendRequest } from '@/lib/friendships';
import { createOrGetDirectConversation } from '@/lib/messaging';
import {
  createStory,
  deleteStory,
  getStoryById,
  getStoryRingStatusMap,
  getUserActiveStories,
  listStoryFeed,
  listStoryViews,
  recordStoryView,
} from '@/lib/stories';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for FEAT-001 stories integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

describe('FEAT-001 Stories Data Model, Privacy, Concurrency, Expiry & Deletion (PostgreSQL)', () => {
  const handle = createDb({ connectionUrl: TEST_DATABASE_URL, driver: 'pg' });
  const db = handle.db;
  const createdUserIds: string[] = [];
  const createdConversationIds: string[] = [];

  async function seedUser(prefix: string) {
    const id = generateUuidV7();
    const suffix = randomUUID().slice(0, 8);
    const username = `${prefix}_${suffix}`.toLowerCase().slice(0, 30);
    await db.insert(users).values({
      id,
      name: `${prefix} User`,
      email: `${username}@example.test`,
      emailVerified: true,
      username,
      themePreference: 'system',
    });
    createdUserIds.push(id);
    return { id, username };
  }

  async function seedStoryMediaAsset(ownerId: string, purpose: 'STORY_IMAGE' | 'POST_IMAGE' = 'STORY_IMAGE') {
    const id = generateUuidV7();
    const publicId = `socialbook/stories/${ownerId}/${id}`;
    await db.insert(mediaAssets).values({
      id,
      ownerId,
      purpose,
      attachedPostId: null,
      attachedStoryId: null,
      displayOrder: null,
      cloudinaryPublicId: publicId,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${publicId}.webp`,
      mimeType: 'image/webp',
      byteSize: 120_000,
      width: 1080,
      height: 1920,
    });
    return { id, publicId };
  }

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL, driver: 'pg' });
  });

  afterAll(async () => {
    if (createdConversationIds.length > 0) {
      await db.delete(conversations).where(inArray(conversations.id, createdConversationIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await handle.close();
  });

  it('creates IMAGE-only and 3-background TEXT stories, rejects cross-user/wrong-purpose assets, and enforces 3-active-story cap under concurrency', async () => {
    const alice = await seedUser('st_alice');
    const bob = await seedUser('st_bob');
    const baseTime = new Date('2026-12-04T02:00:00.000Z');

    const aliceImg1 = await seedStoryMediaAsset(alice.id, 'STORY_IMAGE');
    const alicePostImg = await seedStoryMediaAsset(alice.id, 'POST_IMAGE');
    const bobImg = await seedStoryMediaAsset(bob.id, 'STORY_IMAGE');

    // Cross-user asset hijacking -> 403
    await expect(
      createStory(
        { db, now: () => baseTime },
        alice.id,
        { type: 'IMAGE', visibility: 'PUBLIC', mediaAssetId: bobImg.id },
      ),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Wrong purpose (POST_IMAGE) -> 400
    await expect(
      createStory(
        { db, now: () => baseTime },
        alice.id,
        { type: 'IMAGE', visibility: 'PUBLIC', mediaAssetId: alicePostImg.id },
      ),
    ).rejects.toMatchObject({ statusCode: 400 });

    // 1. Valid IMAGE story
    const created1 = await createStory(
      { db, now: () => baseTime },
      alice.id,
      { type: 'IMAGE', visibility: 'PUBLIC', mediaAssetId: aliceImg1.id },
    );
    expect(created1.activeCount).toBe(1);
    expect(created1.story.imageUrl).toContain(aliceImg1.publicId);
    expect(created1.story.textContent).toBeNull();
    expect(created1.story.expiresAt).toBe('2026-12-05T02:00:00.000Z');

    // Reusing already attached asset -> 409
    await expect(
      createStory(
        { db, now: () => baseTime },
        alice.id,
        { type: 'IMAGE', visibility: 'PUBLIC', mediaAssetId: aliceImg1.id },
      ),
    ).rejects.toMatchObject({ statusCode: 409 });

    // 2. Valid TEXT story
    const created2 = await createStory(
      { db, now: () => new Date(baseTime.getTime() + 1_000) },
      alice.id,
      {
        type: 'TEXT',
        visibility: 'PUBLIC',
        textContent: 'Second story!',
        backgroundStyle: 'SUNSET_CORAL',
      },
    );
    expect(created2.activeCount).toBe(2);

    // 3. Concurrent burst of 3 creation attempts when 2 are already active -> exactly 1 succeeds, 2 fail with 409 Conflict!
    const burstResults = await Promise.allSettled([
      createStory(
        { db, now: () => new Date(baseTime.getTime() + 2_000) },
        alice.id,
        { type: 'TEXT', visibility: 'PUBLIC', textContent: 'Burst A', backgroundStyle: 'OCEAN_BLUE' },
      ),
      createStory(
        { db, now: () => new Date(baseTime.getTime() + 3_000) },
        alice.id,
        { type: 'TEXT', visibility: 'PUBLIC', textContent: 'Burst B', backgroundStyle: 'MIDNIGHT_SLATE' },
      ),
      createStory(
        { db, now: () => new Date(baseTime.getTime() + 4_000) },
        alice.id,
        { type: 'TEXT', visibility: 'PUBLIC', textContent: 'Burst C', backgroundStyle: 'SUNSET_CORAL' },
      ),
    ]);

    const fulfilled = burstResults.filter((r) => r.status === 'fulfilled');
    const rejected = burstResults.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(AppError);
      expect(((r as PromiseRejectedResult).reason as AppError).statusCode).toBe(409);
    }

    // Early manual deletion frees a slot and triggers best-effort Cloudinary deletion
    const deleteAssetMock = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      deleteStory({ db, now: () => baseTime, deleteAsset: deleteAssetMock }, bob.id, created1.story.id),
    ).rejects.toMatchObject({ statusCode: 403 });

    const deleted = await deleteStory(
      { db, now: () => baseTime, deleteAsset: deleteAssetMock },
      alice.id,
      created1.story.id,
    );
    expect(deleted).toEqual({ deleted: true, id: created1.story.id, activeCount: 2 });
    expect(deleteAssetMock).toHaveBeenCalledWith(aliceImg1.publicId);

    // Now Alice can create a 3rd active story again!
    const createdReplacement = await createStory(
      { db, now: () => new Date(baseTime.getTime() + 5_000) },
      alice.id,
      {
        type: 'TEXT',
        visibility: 'PRIVATE',
        textContent: 'Slot freed!',
        backgroundStyle: 'MIDNIGHT_SLATE',
      },
    );
    expect(createdReplacement.activeCount).toBe(3);
  });

  it('strictly enforces PUBLIC vs author-only PRIVATE visibility (including blocking accepted friends), 24h expiry, views, and batched story rings', async () => {
    const author = await seedUser('vis_author');
    const friend = await seedUser('vis_friend');
    const follower = await seedUser('vis_follow');
    const stranger = await seedUser('vis_stranger');

    // Make `friend` an accepted friend of `author`, and `follower` follow `author`
    await sendFriendRequest({ db, redis: null }, author.id, friend.id);
    await acceptFriendRequest({ db, redis: null }, friend.id, author.id);
    await followUser({ db, redis: null }, follower.id, author.id);

    const t0 = new Date('2026-12-04T03:00:00.000Z');
    const t25h = new Date(t0.getTime() + 25 * 60 * 60 * 1000);

    // Author posts 1 PRIVATE story first
    const privateStory = await createStory(
      { db, now: () => t0 },
      author.id,
      {
        type: 'TEXT',
        visibility: 'PRIVATE',
        textContent: 'Secret diary story',
        backgroundStyle: 'MIDNIGHT_SLATE',
      },
    );

    // Author sees own PRIVATE story & own ring is 'unseen'
    const ownDetail = await getStoryById({ db, now: () => t0 }, author.id, privateStory.story.id);
    expect(ownDetail.story.id).toBe(privateStory.story.id);
    expect(
      await getStoryRingStatusMap(db, author.id, [author.id], t0),
    ).toEqual({ [author.id]: 'unseen' });

    // Accepted FRIEND, FOLLOWER, and STRANGER are ALL blocked from PRIVATE story (403, excluded from feed/user/rings)
    for (const viewer of [friend, follower, stranger]) {
      await expect(
        getStoryById({ db, now: () => t0 }, viewer.id, privateStory.story.id),
      ).rejects.toMatchObject({ statusCode: 403 });

      // Even after 25h expiry, PRIVATE story still returns 403 (never leaks expiry via 410!)
      await expect(
        getStoryById({ db, now: () => t25h }, viewer.id, privateStory.story.id),
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        recordStoryView({ db, now: () => t0 }, viewer.id, privateStory.story.id),
      ).rejects.toMatchObject({ statusCode: 403 });

      const userStories = await getUserActiveStories({ db, now: () => t0 }, viewer.id, author.username);
      expect(userStories.group).toBeNull();

      const ringMap = await getStoryRingStatusMap(db, viewer.id, [author.id], t0);
      expect(ringMap[author.id]).toBe('none');
    }

    // Unauthenticated ring check always returns 'none'
    expect(await getStoryRingStatusMap(db, null, [author.id], t0)).toEqual({ [author.id]: 'none' });

    // Author now posts a PUBLIC story -> Friend, Follower, and Stranger can all access PUBLIC story (never PRIVATE!)
    const publicStory = await createStory(
      { db, now: () => new Date(t0.getTime() + 1_000) },
      author.id,
      {
        type: 'TEXT',
        visibility: 'PUBLIC',
        textContent: 'Public hello!',
        backgroundStyle: 'OCEAN_BLUE',
      },
    );

    // Feed includes author for friend & follower (only PUBLIC story), excludes author for stranger
    const friendFeed = await listStoryFeed({ db, now: () => new Date(t0.getTime() + 2_000) }, friend.id);
    expect(friendFeed.groups).toHaveLength(1);
    expect(friendFeed.groups[0]!.stories.map((s) => s.id)).toEqual([publicStory.story.id]);
    expect(friendFeed.groups[0]!.hasUnseen).toBe(true);

    const followerFeed = await listStoryFeed({ db, now: () => new Date(t0.getTime() + 2_000) }, follower.id);
    expect(followerFeed.groups).toHaveLength(1);
    expect(followerFeed.groups[0]!.stories.map((s) => s.id)).toEqual([publicStory.story.id]);

    const strangerFeed = await listStoryFeed({ db, now: () => new Date(t0.getTime() + 2_000) }, stranger.id);
    expect(strangerFeed.groups).toHaveLength(0);

    // Stranger CAN still directly view author's PUBLIC story via profile/link
    const strangerDirect = await getStoryById(
      { db, now: () => new Date(t0.getTime() + 2_000) },
      stranger.id,
      publicStory.story.id,
    );
    expect(strangerDirect.story.id).toBe(publicStory.story.id);
    expect(strangerDirect.group.stories.map((s) => s.id)).toEqual([publicStory.story.id]);

    // Ring is 'unseen' before viewing, transitions to 'seen' after recording view
    expect(
      await getStoryRingStatusMap(db, friend.id, [author.id], new Date(t0.getTime() + 2_000)),
    ).toEqual({ [author.id]: 'unseen' });

    await recordStoryView({ db, now: () => new Date(t0.getTime() + 3_000) }, friend.id, publicStory.story.id);
    await recordStoryView({ db, now: () => new Date(t0.getTime() + 4_000) }, friend.id, publicStory.story.id); // idempotent!
    await recordStoryView({ db, now: () => new Date(t0.getTime() + 4_000) }, author.id, publicStory.story.id); // self view excluded from author's viewer list!

    expect(
      await getStoryRingStatusMap(db, friend.id, [author.id], new Date(t0.getTime() + 5_000)),
    ).toEqual({ [author.id]: 'seen' });

    // Viewer list: author-only (non-author gets 403), excludes self-views, exposes zero email fields
    await expect(listStoryViews({ db }, friend.id, publicStory.story.id)).rejects.toMatchObject({
      statusCode: 403,
    });
    const views = await listStoryViews({ db }, author.id, publicStory.story.id);
    expect(views.totalViews).toBe(1);
    expect(views.viewers[0]!.user.id).toBe(friend.id);
    expect('email' in views.viewers[0]!.user).toBe(false);

    // After 24h expiry (t25h): excluded from feed/user/rings AND returns 410 Gone, while DB row remains retained
    await expect(
      getStoryById({ db, now: () => t25h }, friend.id, publicStory.story.id),
    ).rejects.toMatchObject({ statusCode: 410 });
    expect((await listStoryFeed({ db, now: () => t25h }, friend.id)).groups).toHaveLength(0);
    expect(await getStoryRingStatusMap(db, friend.id, [author.id], t25h)).toEqual({
      [author.id]: 'none',
    });

    const [retainedRow] = await db
      .select({ id: stories.id })
      .from(stories)
      .where(eq(stories.id, publicStory.story.id))
      .limit(1);
    expect(retainedRow?.id).toBe(publicStory.story.id);
  });

  it('cleans up authored stories, reactions, views, and STORY_IMAGE Cloudinary assets on Hybrid Account Deletion while detaching chat story_id', async () => {
    const author = await seedUser('del_author');
    const replier = await seedUser('del_replier');
    const now = new Date('2026-12-04T04:00:00.000Z');

    // Seed OAuth account + fresh session so Hybrid Account Deletion re-auth passes
    await db.insert(accounts).values({
      id: generateUuidV7(),
      userId: author.id,
      accountId: `google-${author.id}`,
      providerId: 'google',
    });
    await db.insert(sessions).values({
      id: generateUuidV7(),
      userId: author.id,
      token: `tok-${randomUUID()}`,
      expiresAt: new Date(now.getTime() + 3600_000),
      createdAt: now,
    });

    const asset = await seedStoryMediaAsset(author.id, 'STORY_IMAGE');
    const { story } = await createStory(
      { db, now: () => now },
      author.id,
      { type: 'IMAGE', visibility: 'PUBLIC', mediaAssetId: asset.id },
    );

    await db.insert(storyReactions).values({ storyId: story.id, userId: replier.id });
    await recordStoryView({ db, now: () => now }, replier.id, story.id);

    // Create a DM message referencing this story snapshot
    const dm = await createOrGetDirectConversation({ db }, replier.id, author.id);
    createdConversationIds.push(dm.conversation.id);
    const replyMsgId = generateUuidV7();
    await db.insert(messages).values({
      id: replyMsgId,
      conversationId: dm.conversation.id,
      senderId: replier.id,
      body: 'Nice story!',
      hasStorySnapshot: true,
      storyId: story.id,
    });

    const deletedPublicIds: string[] = [];
    const deletionResult = await deleteUserAccountHybrid(
      {
        db,
        redis: {
          del: vi.fn().mockResolvedValue(1),
          publish: vi.fn().mockResolvedValue(1),
        },
        now: () => now.getTime(),
        deleteAssets: vi.fn(async (ids) => {
          deletedPublicIds.push(...ids);
          return { deleted: [...ids], failed: [] };
        }),
      },
      {
        userId: author.id,
        sessionCreatedAt: now,
        confirmText: 'DELETE',
      },
    );

    expect(deletionResult.deleted).toBe(true);
    expect(deletedPublicIds).toContain(asset.publicId);

    // Stories, reactions, and views cascaded cleanly
    expect(await db.select().from(stories).where(eq(stories.id, story.id))).toHaveLength(0);
    expect(await db.select().from(storyReactions).where(eq(storyReactions.storyId, story.id))).toHaveLength(0);
    expect(await db.select().from(storyViews).where(eq(storyViews.storyId, story.id))).toHaveLength(0);

    // Chat reply message preserved with storyId = NULL and hasStorySnapshot = true ("Story unavailable")
    const [preservedMsg] = await db
      .select({
        id: messages.id,
        body: messages.body,
        hasStorySnapshot: messages.hasStorySnapshot,
        storyId: messages.storyId,
      })
      .from(messages)
      .where(eq(messages.id, replyMsgId))
      .limit(1);

    expect(preservedMsg).toEqual({
      id: replyMsgId,
      body: 'Nice story!',
      hasStorySnapshot: true,
      storyId: null,
    });
  });
});
