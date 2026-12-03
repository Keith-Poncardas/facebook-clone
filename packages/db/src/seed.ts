import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  commentLikes,
  comments,
  conversationParticipants,
  conversations,
  type DbSchema,
  follows,
  friendships,
  mediaAssets,
  messages,
  notifications,
  postLikes,
  posts,
  users,
} from './schema/index.js';

export const SEED_FIXTURES = {
  users: {
    alice: '01950000-0001-7000-8000-000000000001',
    bob: '01950000-0002-7000-8000-000000000002',
    charlie: '01950000-0003-7000-8000-000000000003',
    dana: '01950000-0004-7000-8000-000000000004',
  },
  posts: {
    alicePublic: '01950000-0010-7000-8000-000000000010',
    bobFriends: '01950000-0011-7000-8000-000000000011',
    aliceOnlyMe: '01950000-0012-7000-8000-000000000012',
    charlieShare: '01950000-0013-7000-8000-000000000013',
  },
  media: {
    alicePostImg: '01950000-0020-7000-8000-000000000020',
  },
  comments: {
    level1: '01950000-0030-7000-8000-000000000030',
    level2: '01950000-0031-7000-8000-000000000031',
    level3: '01950000-0032-7000-8000-000000000032',
    lockedTopLevel: '01950000-0033-7000-8000-000000000033',
  },
  friendships: {
    aliceBob: '01950000-0040-7000-8000-000000000040',
    aliceCharliePending: '01950000-0041-7000-8000-000000000041',
  },
  conversations: {
    aliceBobDirect: '01950000-0050-7000-8000-000000000050',
    buildersGroup: '01950000-0051-7000-8000-000000000051',
  },
  messages: {
    dm1: '01950000-0060-7000-8000-000000000060',
    dm2: '01950000-0061-7000-8000-000000000061',
    group1: '01950000-0062-7000-8000-000000000062',
  },
  notifications: {
    bobLikedAlicePost: '01950000-0070-7000-8000-000000000070',
    danaFollowedAlice: '01950000-0071-7000-8000-000000000071',
  },
} as const;

export interface SeedResult {
  usersSeeded: number;
  postsSeeded: number;
  commentsSeeded: number;
  conversationsSeeded: number;
}

/**
 * Idempotently populates realistic local development data across all social,
 * content, messaging, and notification domains. Refuses execution in production.
 */
export async function seedDatabase(
  db: NodePgDatabase<DbSchema>,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): Promise<SeedResult> {
  if (nodeEnv === 'production') {
    throw new Error('[@repo/db] Refusing to run development seed script in NODE_ENV=production.');
  }

  const now = new Date('2026-12-01T12:00:00.000Z');
  const { alice, bob, charlie, dana } = SEED_FIXTURES.users;

  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values([
        {
          id: alice,
          name: 'Alice Rivera',
          email: 'alice@example.com',
          emailVerified: true,
          username: 'alice_dev',
          bio: 'Full-stack engineer building social apps.',
          themePreference: 'light',
        },
        {
          id: bob,
          name: 'Bob Chen',
          email: 'bob@example.com',
          emailVerified: true,
          username: 'bob_builder',
          bio: 'Coffee, Postgres, and distributed systems.',
          themePreference: 'dark',
        },
        {
          id: charlie,
          name: 'Charlie Patel',
          email: 'charlie@example.com',
          emailVerified: true,
          username: 'charlie_ops',
          bio: 'Reliability & realtime infrastructure.',
          themePreference: 'system',
        },
        {
          id: dana,
          name: 'Dana Morales',
          email: 'dana@example.com',
          emailVerified: true,
          username: 'dana_design',
          bio: 'Product design & accessibility advocate.',
          themePreference: 'light',
        },
      ])
      .onConflictDoNothing();

    // Independent Friends (mutual) vs Following (one-way)
    await tx
      .insert(friendships)
      .values([
        {
          id: SEED_FIXTURES.friendships.aliceBob,
          userLowId: alice,
          userHighId: bob,
          requesterId: alice,
          status: 'ACCEPTED',
          acceptedAt: now,
        },
        {
          id: SEED_FIXTURES.friendships.aliceCharliePending,
          userLowId: alice,
          userHighId: charlie,
          requesterId: charlie,
          status: 'PENDING',
        },
      ])
      .onConflictDoNothing();

    // Dana follows Alice without being friends; Alice & Bob are friends without Bob following Alice
    await tx
      .insert(follows)
      .values([
        { followerId: dana, followingId: alice },
        { followerId: charlie, followingId: alice },
      ])
      .onConflictDoNothing();

    await tx
      .insert(posts)
      .values([
        {
          id: SEED_FIXTURES.posts.alicePublic,
          authorId: alice,
          content: 'Launching our new PostgreSQL + Drizzle foundation today! #dev',
          visibility: 'PUBLIC',
          isShare: false,
        },
        {
          id: SEED_FIXTURES.posts.bobFriends,
          authorId: bob,
          content: 'Weekend hiking plans — visible to friends only.',
          visibility: 'FRIENDS',
          isShare: false,
        },
        {
          id: SEED_FIXTURES.posts.aliceOnlyMe,
          authorId: alice,
          content: 'Private architecture scratchpad note.',
          visibility: 'ONLY_ME',
          isShare: false,
        },
        {
          id: SEED_FIXTURES.posts.charlieShare,
          authorId: charlie,
          content: 'Excited to see this ship!',
          visibility: 'PUBLIC',
          isShare: true,
          sharedPostId: SEED_FIXTURES.posts.alicePublic,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(mediaAssets)
      .values([
        {
          id: SEED_FIXTURES.media.alicePostImg,
          ownerId: alice,
          purpose: 'POST_IMAGE',
          attachedPostId: SEED_FIXTURES.posts.alicePublic,
          displayOrder: 0,
          cloudinaryPublicId: 'seed/alice_launch_banner',
          secureUrl: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
          mimeType: 'image/jpeg',
          byteSize: 245_760,
          width: 1200,
          height: 630,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(postLikes)
      .values([
        { postId: SEED_FIXTURES.posts.alicePublic, userId: bob },
        { postId: SEED_FIXTURES.posts.alicePublic, userId: dana },
      ])
      .onConflictDoNothing();

    // 3-level nested comment thread + one reply-locked top-level comment
    await tx
      .insert(comments)
      .values([
        {
          id: SEED_FIXTURES.comments.level1,
          postId: SEED_FIXTURES.posts.alicePublic,
          authorId: bob,
          depth: 1,
          content: 'Congrats on the schema milestone!',
        },
        {
          id: SEED_FIXTURES.comments.level2,
          postId: SEED_FIXTURES.posts.alicePublic,
          authorId: alice,
          parentCommentId: SEED_FIXTURES.comments.level1,
          rootCommentId: SEED_FIXTURES.comments.level1,
          depth: 2,
          content: 'Thanks Bob! UUIDv7 keys and pg_trgm are live.',
        },
        {
          id: SEED_FIXTURES.comments.level3,
          postId: SEED_FIXTURES.posts.alicePublic,
          authorId: dana,
          parentCommentId: SEED_FIXTURES.comments.level2,
          rootCommentId: SEED_FIXTURES.comments.level1,
          depth: 3,
          content: 'Can confirm search feels super snappy.',
        },
        {
          id: SEED_FIXTURES.comments.lockedTopLevel,
          postId: SEED_FIXTURES.posts.alicePublic,
          authorId: charlie,
          depth: 1,
          content: 'Release announcement comment (replies locked by author).',
          repliesDisabled: true,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(commentLikes)
      .values([{ commentId: SEED_FIXTURES.comments.level1, userId: alice }])
      .onConflictDoNothing();

    // 1 DIRECT + 1 GROUP conversation (text-only messaging)
    await tx
      .insert(conversations)
      .values([
        {
          id: SEED_FIXTURES.conversations.aliceBobDirect,
          type: 'DIRECT',
          directPairKey: `${alice}:${bob}`,
          createdById: alice,
          lastMessageAt: now,
        },
        {
          id: SEED_FIXTURES.conversations.buildersGroup,
          type: 'GROUP',
          name: 'Core Builders',
          createdById: alice,
          lastMessageAt: now,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(conversationParticipants)
      .values([
        {
          conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
          userId: alice,
          role: 'MEMBER',
        },
        {
          conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
          userId: bob,
          role: 'MEMBER',
        },
        {
          conversationId: SEED_FIXTURES.conversations.buildersGroup,
          userId: alice,
          role: 'ADMIN',
        },
        {
          conversationId: SEED_FIXTURES.conversations.buildersGroup,
          userId: bob,
          role: 'MEMBER',
        },
        {
          conversationId: SEED_FIXTURES.conversations.buildersGroup,
          userId: charlie,
          role: 'MEMBER',
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(messages)
      .values([
        {
          id: SEED_FIXTURES.messages.dm1,
          conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
          senderId: alice,
          body: 'Hey Bob, ready to test the new DB migrations?',
        },
        {
          id: SEED_FIXTURES.messages.dm2,
          conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
          senderId: bob,
          body: 'Yep, running local Postgres 18 right now!',
        },
        {
          id: SEED_FIXTURES.messages.group1,
          conversationId: SEED_FIXTURES.conversations.buildersGroup,
          senderId: alice,
          body: 'Welcome to the Core Builders group chat.',
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(notifications)
      .values([
        {
          id: SEED_FIXTURES.notifications.bobLikedAlicePost,
          recipientId: alice,
          actorId: bob,
          type: 'POST_LIKE',
          postId: SEED_FIXTURES.posts.alicePublic,
          dedupKey: `POST_LIKE:${SEED_FIXTURES.posts.alicePublic}`,
        },
        {
          id: SEED_FIXTURES.notifications.danaFollowedAlice,
          recipientId: alice,
          actorId: dana,
          type: 'NEW_FOLLOWER',
          dedupKey: `NEW_FOLLOWER:${alice}`,
        },
      ])
      .onConflictDoNothing();
  });

  return {
    usersSeeded: 4,
    postsSeeded: 4,
    commentsSeeded: 4,
    conversationsSeeded: 2,
  };
}
