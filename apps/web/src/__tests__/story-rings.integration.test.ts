import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  comments,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  inArray,
  migrateDb,
  notifications,
  posts,
  stories,
  users,
} from '@repo/db';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createComment, listPostComments } from '@/lib/comments';
import { followUser, listUserFollowers, listUserFollowing } from '@/lib/follows';
import { acceptFriendRequest, listUserFriends, sendFriendRequest } from '@/lib/friendships';
import { createOrGetDirectConversation, listConversations } from '@/lib/messaging';
import { createNotification, listNotifications } from '@/lib/notifications';
import { createPost, getPostByIdForViewer, listNewsfeedPosts, sharePost } from '@/lib/posts';
import { listDiscoverPeople, searchUsers } from '@/lib/search';
import { createStory, recordStoryView } from '@/lib/stories';
import { getStoryRingStatusMap } from '@/lib/story-rings';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for FEAT-004 story ring integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

describe('FEAT-004 Visibility-Aware Batched Story Ring Hydration (PostgreSQL)', () => {
  const handle = createDb({ connectionUrl: TEST_DATABASE_URL, driver: 'pg' });
  const db = handle.db;
  const createdUserIds: string[] = [];
  const createdConversationIds: string[] = [];
  const createdPostIds: string[] = [];

  async function seedUser(prefix: string, nameSuffix: string) {
    const id = generateUuidV7();
    const suffix = randomUUID().slice(0, 8);
    const username = `${prefix}_${suffix}`.toLowerCase().slice(0, 30);
    await db.insert(users).values({
      id,
      name: `${prefix} ${nameSuffix}`,
      email: `${username}@ring-test.example`,
      emailVerified: true,
      username,
      themePreference: 'system',
    });
    createdUserIds.push(id);
    return { id, username, name: `${prefix} ${nameSuffix}` };
  }

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL, driver: 'pg' });
  });

  afterAll(async () => {
    try {
      if (createdPostIds.length > 0) {
        await db.delete(comments).where(inArray(comments.postId, createdPostIds));
        await db.delete(posts).where(inArray(posts.id, createdPostIds));
      }
      if (createdConversationIds.length > 0) {
        await db
          .delete(conversations)
          .where(inArray(conversations.id, createdConversationIds));
      }
      if (createdUserIds.length > 0) {
        await db
          .delete(notifications)
          .where(inArray(notifications.recipientId, createdUserIds));
        await db.delete(stories).where(inArray(stories.authorId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
    } finally {
      await handle.close();
    }
  });

  it('hydrates visibility-aware storyRing consistently across Posts, Shared Posts, Comments, Messenger, Friends, Follows, Search/Discover, and Notifications without leaking PRIVATE or expired stories', async () => {
    const token = randomUUID().slice(0, 6);
    const alice = await seedUser('ringa', `Alice ${token}`);
    const bob = await seedUser('ringb', `Bob ${token}`);
    const carol = await seedUser('ringc', `Carol ${token}`);

    // Alice and Bob become accepted friends; Carol is a non-friend who follows Alice.
    await sendFriendRequest({ db, redis: null }, alice.id, bob.id);
    await acceptFriendRequest({ db, redis: null }, bob.id, alice.id);
    await followUser({ db, redis: null }, carol.id, alice.id);

    // Alice publishes a PUBLIC post, Bob comments on it, Carol shares Alice's post.
    const alicePost = await createPost(
      { db, redis: null },
      alice.id,
      { content: `Ring test public post ${token}`, visibility: 'PUBLIC', mediaAssetIds: [] },
    );
    createdPostIds.push(alicePost.id);

    const bobComment = await createComment(
      { db, redis: null },
      bob.id,
      alicePost.id,
      { content: `Bob comment ${token}` },
    );
    expect(bobComment.comment.id).toBeTruthy();

    const carolShare = await sharePost(
      { db, redis: null },
      carol.id,
      alicePost.id,
      { content: `Carol sharing Alice ${token}`, visibility: 'PUBLIC' },
    );
    createdPostIds.push(carolShare.post.id);

    // Direct conversation between Alice and Bob
    const dm = await createOrGetDirectConversation({ db }, alice.id, bob.id);
    createdConversationIds.push(dm.conversation.id);

    // Notification from Alice -> Bob
    await createNotification(
      { db, redis: null, publishNotification: async () => true },
      {
        recipientId: bob.id,
        actorId: alice.id,
        type: 'POST_LIKE',
        postId: alicePost.id,
      },
    );

    // 1. Alice creates ONLY a PRIVATE story -> only Alice sees her own ring; Bob (friend!) and Carol see 'none'.
    const privateStory = await createStory({ db, redis: null }, alice.id, {
      type: 'TEXT',
      visibility: 'PRIVATE',
      textContent: 'Author only secret story',
      backgroundStyle: 'MIDNIGHT_SLATE',
    });

    expect((await getStoryRingStatusMap(db, alice.id, [alice.id]))[alice.id]).toBe('unseen');
    expect((await getStoryRingStatusMap(db, bob.id, [alice.id]))[alice.id]).toBe('none');
    expect((await getStoryRingStatusMap(db, carol.id, [alice.id]))[alice.id]).toBe('none');
    expect((await getStoryRingStatusMap(db, null, [alice.id]))[alice.id]).toBe('none');

    const bobFeedPrivate = await listNewsfeedPosts({ db }, bob.id, { limit: 20 });
    const alicePostInBobFeedPrivate = bobFeedPrivate.items.find((p) => p.id === alicePost.id);
    expect(alicePostInBobFeedPrivate?.author.storyRing).toBe('none');

    const bobConvsPrivate = await listConversations({ db }, bob.id, { limit: 20 });
    const dmInBobListPrivate = bobConvsPrivate.items.find((c) => c.id === dm.conversation.id);
    expect(dmInBobListPrivate?.otherUser?.storyRing).toBe('none');

    // 2. Alice publishes a PUBLIC story -> Bob (friend) AND Carol (non-friend) both see 'unseen' across ALL surfaces;
    //    unauthenticated visitors still receive strictly 'none'.
    const publicStory = await createStory({ db, redis: null }, alice.id, {
      type: 'TEXT',
      visibility: 'PUBLIC',
      textContent: 'Hello public world!',
      backgroundStyle: 'OCEAN_BLUE',
    });

    // Posts & Newsfeed (Bob sees unseen on Alice's post; Alice's shared embed inside Carol's share is also unseen)
    const bobFeedPublic = await listNewsfeedPosts({ db }, bob.id, { limit: 20 });
    expect(bobFeedPublic.items.find((p) => p.id === alicePost.id)?.author.storyRing).toBe('unseen');

    const carolShareDetailForBob = await getPostByIdForViewer({ db }, carolShare.post.id, bob.id);
    expect(carolShareDetailForBob?.author.storyRing).toBe('none');
    expect(
      carolShareDetailForBob?.sharedPost?.status === 'AVAILABLE'
        ? carolShareDetailForBob.sharedPost.post.author.storyRing
        : null,
    ).toBe('unseen');

    // Unauthenticated post detail -> strictly 'none'
    const anonPostDetail = await getPostByIdForViewer({ db }, alicePost.id, null);
    expect(anonPostDetail?.author.storyRing).toBe('none');

    // Comments: Bob has no story ('none'), Alice posts a reply and has 'unseen' for Bob
    await createComment(
      { db, redis: null },
      alice.id,
      alicePost.id,
      { content: `Alice reply ${token}`, parentCommentId: bobComment.comment.id },
    );
    const commentsForBob = await listPostComments({ db }, alicePost.id, bob.id, { limit: 20 });
    expect(commentsForBob.items[0]?.author?.storyRing).toBe('none');
    expect(commentsForBob.items[0]?.replies[0]?.author?.storyRing).toBe('unseen');

    // Unauthenticated comments -> strictly 'none'
    const commentsForAnon = await listPostComments({ db }, alicePost.id, null, { limit: 20 });
    expect(commentsForAnon.items[0]?.replies[0]?.author?.storyRing).toBe('none');

    // Messenger conversations (otherUser + participants)
    const bobConvsPublic = await listConversations({ db }, bob.id, { limit: 20 });
    const dmForBob = bobConvsPublic.items.find((c) => c.id === dm.conversation.id);
    expect(dmForBob?.otherUser?.storyRing).toBe('unseen');
    expect(dmForBob?.participants.find((p) => p.userId === alice.id)?.storyRing).toBe('unseen');

    // Friends list (also powers ContactsWidget)
    const bobFriends = await listUserFriends(db, bob.id, { viewerId: bob.id, limit: 20 });
    expect(bobFriends.items.find((i) => i.user.id === alice.id)?.user.storyRing).toBe('unseen');
    const bobFriendsAnon = await listUserFriends(db, bob.id, { viewerId: null, limit: 20 });
    expect(bobFriendsAnon.items.find((i) => i.user.id === alice.id)?.user.storyRing).toBe('none');

    // Follows (following & followers)
    const carolFollowing = await listUserFollowing(db, carol.id, { viewerId: carol.id, limit: 20 });
    expect(carolFollowing.items.find((i) => i.user.id === alice.id)?.user.storyRing).toBe('unseen');
    const aliceFollowers = await listUserFollowers(db, alice.id, { viewerId: bob.id, limit: 20 });
    expect(aliceFollowers.items.find((i) => i.user.id === carol.id)?.user.storyRing).toBe('none');

    // Search users & Discover People
    const carolSearch = await searchUsers({ db }, carol.id, { q: alice.username, limit: 10 });
    expect(carolSearch.items.find((i) => i.user.id === alice.id)?.user.storyRing).toBe('unseen');

    const carolDiscover = await listDiscoverPeople({ db }, carol.id, { limit: 50 });
    const aliceInDiscover = carolDiscover.items.find((i) => i.user.id === alice.id);
    expect(aliceInDiscover?.user.storyRing).toBe('unseen');

    // Notifications actor ring
    const bobNotifs = await listNotifications({ db, redis: null }, bob.id, { limit: 20 });
    expect(bobNotifs.items.find((n) => n.actor.id === alice.id)?.actor.storyRing).toBe('unseen');

    // 3. Bob views Alice's PUBLIC story -> Bob's ring for Alice transitions from 'unseen' to 'seen',
    //    while Carol (who has not viewed it yet) still sees 'unseen'.
    await recordStoryView({ db, redis: null }, bob.id, publicStory.story.id);

    const bobConvsSeen = await listConversations({ db }, bob.id, { limit: 20 });
    expect(
      bobConvsSeen.items.find((c) => c.id === dm.conversation.id)?.otherUser?.storyRing,
    ).toBe('seen');
    expect((await getStoryRingStatusMap(db, carol.id, [alice.id]))[alice.id]).toBe('unseen');

    // 4. Expire Alice's PUBLIC story (backdate expires_at) -> ring disappears ('none') for Bob & Carol
    //    even though Alice still has an active PRIVATE story (which stays 'unseen' ONLY for Alice!).
    const expiredCreatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
    await db
      .update(stories)
      .set({ createdAt: expiredCreatedAt, expiresAt: expiredAt })
      .where(eq(stories.id, publicStory.story.id));

    const bobFeedAfterExpiry = await listNewsfeedPosts({ db }, bob.id, { limit: 20 });
    expect(bobFeedAfterExpiry.items.find((p) => p.id === alicePost.id)?.author.storyRing).toBe(
      'none',
    );
    expect((await getStoryRingStatusMap(db, carol.id, [alice.id]))[alice.id]).toBe('none');
    expect((await getStoryRingStatusMap(db, alice.id, [alice.id]))[alice.id]).toBe('unseen');

    // Expire Alice's PRIVATE story too -> Alice's own ring also clears to 'none'.
    await db
      .update(stories)
      .set({ createdAt: expiredCreatedAt, expiresAt: expiredAt })
      .where(eq(stories.id, privateStory.story.id));
    expect((await getStoryRingStatusMap(db, alice.id, [alice.id]))[alice.id]).toBe('none');
  });
});
