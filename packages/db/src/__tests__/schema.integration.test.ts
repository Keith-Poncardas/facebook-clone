import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { count, eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbClientHandle } from '../client.js';
import { migrateDb } from '../migrate.js';
import {
  comments,
  conversations,
  follows,
  friendships,
  mediaAssets,
  messages,
  notifications,
  posts,
  sessions,
  users,
} from '../schema/index.js';
import { SEED_FIXTURES, seedDatabase } from '../seed.js';
import { generateUuidV7 } from '../uuid.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

function resolveTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is required for pnpm db:test:integration (e.g., postgresql://postgres:postgres@localhost:5432/facebook_clone_test).',
    );
  }

  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run destructive integration tests against database "${dbName}". Database name must end with "_test".`,
    );
  }

  return url;
}

async function resetTestDatabase(connectionUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: connectionUrl });
  try {
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE;');
    await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE;');
    await pool.query('CREATE SCHEMA public;');
    await pool.query('GRANT ALL ON SCHEMA public TO CURRENT_USER;');
  } finally {
    await pool.end();
  }
}

describe('PostgreSQL Drizzle schema, migrations, constraints & seed integration', () => {
  let connectionUrl: string;
  let handle: DbClientHandle;

  beforeAll(async () => {
    connectionUrl = resolveTestDatabaseUrl();
    await resetTestDatabase(connectionUrl);
    await migrateDb({ connectionUrl });
    handle = createDb({ connectionUrl });
  });

  afterAll(async () => {
    if (handle) {
      await handle.close();
    }
  });

  it('applies migrations cleanly with pg_trgm enabled, all 15 tables, 7 enums, and GIN/partial indexes', async () => {
    const extResult = await handle.db.execute<{ extname: string }>(
      sql`SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`,
    );
    expect(extResult.rows.map((r) => r.extname)).toEqual(['pg_trgm']);

    const tablesResult = await handle.db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    );
    expect(tablesResult.rows.map((r) => r.table_name)).toEqual([
      'accounts',
      'comment_likes',
      'comments',
      'conversation_participants',
      'conversations',
      'follows',
      'friendships',
      'media_assets',
      'messages',
      'notifications',
      'post_likes',
      'posts',
      'sessions',
      'users',
      'verifications',
    ]);

    const enumsResult = await handle.db.execute<{ typname: string }>(
      sql`SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' AND t.typtype = 'e' ORDER BY t.typname`,
    );
    expect(enumsResult.rows.map((r) => r.typname)).toEqual([
      'conversation_type_enum',
      'friendship_status_enum',
      'media_purpose_enum',
      'notification_type_enum',
      'participant_role_enum',
      'post_visibility_enum',
      'theme_preference_enum',
    ]);

    const indexesResult = await handle.db.execute<{ indexname: string }>(
      sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
    );
    const indexNames = new Set(indexesResult.rows.map((r) => r.indexname));
    expect(indexNames.has('users_username_trgm_idx')).toBe(true);
    expect(indexNames.has('users_name_trgm_idx')).toBe(true);
    expect(indexNames.has('posts_public_content_trgm_idx')).toBe(true);
    expect(indexNames.has('media_assets_post_order_uidx')).toBe(true);
    expect(indexNames.has('notifications_dedup_uidx')).toBe(true);
    expect(indexNames.has('friendships_pair_uidx')).toBe(true);
    expect(indexNames.has('conversations_direct_pair_uidx')).toBe(true);
  });

  it('seedDatabase refuses NODE_ENV=production and runs idempotently across repeated calls', async () => {
    await expect(seedDatabase(handle.db, 'production')).rejects.toThrowError(
      /NODE_ENV=production/,
    );

    await seedDatabase(handle.db, 'test');

    const snapshotCounts = async () => {
      const [u] = await handle.db.select({ value: count() }).from(users);
      const [p] = await handle.db.select({ value: count() }).from(posts);
      const [c] = await handle.db.select({ value: count() }).from(comments);
      const [f] = await handle.db.select({ value: count() }).from(friendships);
      const [fo] = await handle.db.select({ value: count() }).from(follows);
      const [conv] = await handle.db.select({ value: count() }).from(conversations);
      const [m] = await handle.db.select({ value: count() }).from(messages);
      const [n] = await handle.db.select({ value: count() }).from(notifications);
      return {
        users: u?.value,
        posts: p?.value,
        comments: c?.value,
        friendships: f?.value,
        follows: fo?.value,
        conversations: conv?.value,
        messages: m?.value,
        notifications: n?.value,
      };
    };

    const firstCounts = await snapshotCounts();
    expect(firstCounts).toEqual({
      users: 4,
      posts: 4,
      comments: 4,
      friendships: 2,
      follows: 2,
      conversations: 2,
      messages: 3,
      notifications: 2,
    });

    // Second run must be completely idempotent
    await seedDatabase(handle.db, 'test');
    const secondCounts = await snapshotCounts();
    expect(secondCounts).toEqual(firstCounts);

    // Verify pg_trgm similarity search works on seeded users & PUBLIC posts
    const userSearch = await handle.db.execute<{ username: string }>(
      sql`SELECT username FROM users WHERE username % 'alice_de' OR name ILIKE '%rivera%'`,
    );
    expect(userSearch.rows.some((r) => r.username === 'alice_dev')).toBe(true);
  });

  it('enforces user, media_assets, post, comment, social, messaging, and notification CHECK & UNIQUE constraints', async () => {
    const { alice, bob, charlie } = SEED_FIXTURES.users;
    const publicPostId = SEED_FIXTURES.posts.alicePublic;
    const rootCommentId = SEED_FIXTURES.comments.level1;

    // 1. Invalid username formats
    await expect(
      handle.db.insert(users).values({
        name: 'Bad Upper',
        email: 'bad1@example.com',
        username: 'BadUpper',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(users).values({
        name: 'Too Short',
        email: 'bad2@example.com',
        username: 'ab',
      }),
    ).rejects.toThrow();

    // 2. Oversized media_assets (>4MB post image, >2MB avatar, 0 bytes) & display_order > 3 / duplicate slot
    await expect(
      handle.db.insert(mediaAssets).values({
        ownerId: alice,
        purpose: 'POST_IMAGE',
        cloudinaryPublicId: 'bad/post_over_4mb',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/over.jpg',
        mimeType: 'image/jpeg',
        byteSize: 4_194_305,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(mediaAssets).values({
        ownerId: alice,
        purpose: 'AVATAR',
        cloudinaryPublicId: 'bad/avatar_over_2mb',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/avatar.jpg',
        mimeType: 'image/png',
        byteSize: 2_097_153,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(mediaAssets).values({
        ownerId: alice,
        purpose: 'POST_IMAGE',
        attachedPostId: publicPostId,
        displayOrder: 4,
        cloudinaryPublicId: 'bad/slot_4',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/slot4.jpg',
        mimeType: 'image/jpeg',
        byteSize: 1024,
      }),
    ).rejects.toThrow();

    // Duplicate (attached_post_id, display_order=0) already taken by seeded asset
    await expect(
      handle.db.insert(mediaAssets).values({
        ownerId: alice,
        purpose: 'POST_IMAGE',
        attachedPostId: publicPostId,
        displayOrder: 0,
        cloudinaryPublicId: 'bad/dup_slot_0',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/dup0.jpg',
        mimeType: 'image/jpeg',
        byteSize: 1024,
      }),
    ).rejects.toThrow();

    // Attaching an AVATAR asset to a post is forbidden
    await expect(
      handle.db.insert(mediaAssets).values({
        ownerId: alice,
        purpose: 'AVATAR',
        attachedPostId: publicPostId,
        displayOrder: 1,
        cloudinaryPublicId: 'bad/avatar_on_post',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/av.jpg',
        mimeType: 'image/jpeg',
        byteSize: 1024,
      }),
    ).rejects.toThrow();

    // 3. Posts: self-share & shared_post_id with is_share=false
    const selfPostId = generateUuidV7();
    await expect(
      handle.db.insert(posts).values({
        id: selfPostId,
        authorId: alice,
        content: 'Self share attempt',
        isShare: true,
        sharedPostId: selfPostId,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(posts).values({
        authorId: alice,
        content: 'Missing isShare flag',
        isShare: false,
        sharedPostId: publicPostId,
      }),
    ).rejects.toThrow();

    // 4. Comments: depth 0 or 4, depth 2 missing root_comment_id, soft-delete mismatch
    await expect(
      handle.db.insert(comments).values({
        postId: publicPostId,
        authorId: alice,
        depth: 0,
        content: 'Invalid depth 0',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(comments).values({
        postId: publicPostId,
        authorId: alice,
        parentCommentId: rootCommentId,
        rootCommentId,
        depth: 4,
        content: 'Invalid depth 4',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(comments).values({
        postId: publicPostId,
        authorId: alice,
        parentCommentId: rootCommentId,
        rootCommentId: null,
        depth: 2,
        content: 'Missing rootCommentId',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(comments).values({
        postId: publicPostId,
        authorId: null,
        depth: 1,
        content: 'Should be NULL when deleted',
        deletedAt: new Date(),
      }),
    ).rejects.toThrow();

    // 5. Friendships: non-canonical pair ordering & duplicate pair
    await expect(
      handle.db.insert(friendships).values({
        userLowId: bob,
        userHighId: alice,
        requesterId: bob,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(friendships).values({
        userLowId: alice,
        userHighId: bob,
        requesterId: bob,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(friendships).values({
        userLowId: bob,
        userHighId: charlie,
        requesterId: alice,
      }),
    ).rejects.toThrow();

    // 6. Follows: self-follow
    await expect(
      handle.db.insert(follows).values({
        followerId: alice,
        followingId: alice,
      }),
    ).rejects.toThrow();

    // 7. Conversations & messages constraints
    await expect(
      handle.db.insert(conversations).values({
        type: 'DIRECT',
        directPairKey: `${bob}:${charlie}`,
        name: 'Direct cannot have a name',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(conversations).values({
        type: 'GROUP',
        name: null,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(conversations).values({
        type: 'DIRECT',
        directPairKey: `${alice}:${bob}`,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(messages).values({
        conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
        senderId: alice,
        body: '',
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(messages).values({
        conversationId: SEED_FIXTURES.conversations.aliceBobDirect,
        senderId: alice,
        body: 'a'.repeat(2001),
      }),
    ).rejects.toThrow();

    // 8. Notifications: self-notification & duplicate dedup_key (while NULL dedup_key allows multiple)
    await expect(
      handle.db.insert(notifications).values({
        recipientId: alice,
        actorId: alice,
        type: 'POST_LIKE',
        postId: publicPostId,
      }),
    ).rejects.toThrow();

    await expect(
      handle.db.insert(notifications).values({
        recipientId: alice,
        actorId: bob,
        type: 'POST_LIKE',
        postId: publicPostId,
        dedupKey: `POST_LIKE:${publicPostId}`,
      }),
    ).rejects.toThrow();

    // Multiple non-deduped comment notifications between same users must succeed
    await expect(
      handle.db.insert(notifications).values([
        {
          recipientId: alice,
          actorId: bob,
          type: 'POST_COMMENT',
          postId: publicPostId,
          dedupKey: null,
        },
        {
          recipientId: alice,
          actorId: bob,
          type: 'POST_COMMENT',
          postId: publicPostId,
          dedupKey: null,
        },
      ]),
    ).resolves.toBeDefined();
  });

  it('enforces FK ON DELETE CASCADE and ON DELETE SET NULL anonymization rules', async () => {
    // 1. Deleting an original post detaches reshared posts (shared_post_id = NULL, is_share = true)
    const tempAuthorId = generateUuidV7();
    const sharerId = generateUuidV7();
    await handle.db.insert(users).values([
      {
        id: tempAuthorId,
        name: 'Temp Author',
        email: 'temp_author@example.com',
        username: 'temp_author',
      },
      {
        id: sharerId,
        name: 'Temp Sharer',
        email: 'temp_sharer@example.com',
        username: 'temp_sharer',
      },
    ]);

    const originalPostId = generateUuidV7();
    const resharePostId = generateUuidV7();
    await handle.db.insert(posts).values([
      { id: originalPostId, authorId: tempAuthorId, content: 'Original public post' },
      {
        id: resharePostId,
        authorId: sharerId,
        content: 'Sharing this!',
        isShare: true,
        sharedPostId: originalPostId,
      },
    ]);

    await handle.db.delete(posts).where(eq(posts.id, originalPostId));
    const [reshareAfter] = await handle.db
      .select()
      .from(posts)
      .where(eq(posts.id, resharePostId));
    expect(reshareAfter).toBeDefined();
    expect(reshareAfter?.isShare).toBe(true);
    expect(reshareAfter?.sharedPostId).toBeNull();

    // 2. Deleting a user cascades sessions/posts/follows and anonymizes messages.sender_id = NULL
    const sessionId = generateUuidV7();
    const msgId = generateUuidV7();
    await handle.db.insert(sessions).values({
      id: sessionId,
      userId: tempAuthorId,
      token: `tok_${sessionId}`,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    await handle.db.insert(follows).values({
      followerId: tempAuthorId,
      followingId: sharerId,
    });
    await handle.db.insert(messages).values({
      id: msgId,
      conversationId: SEED_FIXTURES.conversations.buildersGroup,
      senderId: tempAuthorId,
      body: 'Message preserved as Deleted User',
    });

    await handle.db.delete(users).where(eq(users.id, tempAuthorId));

    const remainingSessions = await handle.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, tempAuthorId));
    expect(remainingSessions).toHaveLength(0);

    const remainingFollows = await handle.db
      .select()
      .from(follows)
      .where(eq(follows.followerId, tempAuthorId));
    expect(remainingFollows).toHaveLength(0);

    const [preservedMessage] = await handle.db
      .select()
      .from(messages)
      .where(eq(messages.id, msgId));
    expect(preservedMessage).toBeDefined();
    expect(preservedMessage?.senderId).toBeNull();
    expect(preservedMessage?.body).toBe('Message preserved as Deleted User');
  });
});
