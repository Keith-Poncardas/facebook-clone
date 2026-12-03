import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { comments, createDb, generateUuidV7, inArray, migrateDb, posts, users } from '@repo/db';
import { AppError } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createComment,
  deleteComment,
  editComment,
  likeComment,
  listPostComments,
  setCommentRepliesDisabled,
  unlikeComment,
} from '@/lib/comments';
import { followUser } from '@/lib/follows';
import { acceptFriendRequest, sendFriendRequest } from '@/lib/friendships';
import { createPost, getPostByIdForViewer } from '@/lib/posts';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P4-S1 integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for P4-S1 integration tests.');
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `test:p4s1:${runId}:`;

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];

async function seedUser(opts: { username: string; name: string }) {
  const id = generateUuidV7();
  const [inserted] = await db
    .insert(users)
    .values({
      id,
      name: opts.name,
      email: `${opts.username}@private-test.example.com`,
      username: opts.username,
      bio: `Bio for ${opts.name}`,
    })
    .returning();

  if (!inserted) {
    throw new Error(`Failed to seed user ${opts.username}`);
  }
  createdUserIds.push(inserted.id);
  return inserted;
}

beforeAll(async () => {
  await migrateDb({ connectionUrl: TEST_DATABASE_URL });
  await redis.connect();
}, 30_000);

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(comments).where(inArray(comments.authorId, createdUserIds));
    await db.delete(posts).where(inArray(posts.authorId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await redis.quit().catch(() => undefined);
  await closeRedisClients();
  await closeDb();
}, 30_000);

describe('P4-S1 Comments, 3-Level Nesting, Likes, Hybrid Delete & Subtree Reply-Locking (live Postgres + Redis)', () => {
  it('supports 3-level nesting, L3 reply flattening, cross-post rejection, safe projections, and chronological cursor pagination', async () => {
    const alice = await seedUser({ username: `p4a1_${runId}`, name: 'Alice Thread' });
    const bob = await seedUser({ username: `p4b1_${runId}`, name: 'Bob Thread' });

    const postA = await createPost({ db }, alice.id, { content: 'Post A', visibility: 'PUBLIC' });
    const postB = await createPost({ db }, alice.id, { content: 'Post B', visibility: 'PUBLIC' });

    // Level 1 -> Level 2 -> Level 3 -> Reply to Level 3 (attaches at Level 3 under same Level 2)
    const l1 = await createComment({ db }, alice.id, postA.id, { content: 'Level 1 root' });
    expect(l1.comment.depth).toBe(1);
    expect(l1.comment.parentCommentId).toBeNull();
    expect(l1.comment.rootCommentId).toBeNull();

    const l2 = await createComment({ db }, bob.id, postA.id, {
      content: 'Level 2 reply',
      parentCommentId: l1.comment.id,
    });
    expect(l2.comment.depth).toBe(2);
    expect(l2.comment.parentCommentId).toBe(l1.comment.id);
    expect(l2.comment.rootCommentId).toBe(l1.comment.id);

    const l3First = await createComment({ db }, alice.id, postA.id, {
      content: 'Level 3 reply A',
      parentCommentId: l2.comment.id,
    });
    expect(l3First.comment.depth).toBe(3);
    expect(l3First.comment.parentCommentId).toBe(l2.comment.id);
    expect(l3First.comment.rootCommentId).toBe(l1.comment.id);

    const l3FromL3 = await createComment({ db }, bob.id, postA.id, {
      content: 'Level 3 reply triggered on L3',
      parentCommentId: l3First.comment.id,
    });
    expect(l3FromL3.comment.depth).toBe(3);
    expect(l3FromL3.comment.parentCommentId).toBe(l2.comment.id);
    expect(l3FromL3.comment.rootCommentId).toBe(l1.comment.id);
    expect(l3FromL3.postCommentsCount).toBe(4);

    // Cross-post parentCommentId injection must be rejected with 404
    await expect(
      createComment({ db }, bob.id, postB.id, {
        content: 'Cross-post hijack attempt',
        parentCommentId: l1.comment.id,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    // Add 2 more top-level comments to verify keyset cursor pagination (page size 2)
    const l1Second = await createComment({ db }, bob.id, postA.id, { content: 'Second root' });
    const l1Third = await createComment({ db }, alice.id, postA.id, { content: 'Third root' });

    const page1 = await listPostComments({ db }, postA.id, null, { limit: 2 });
    expect(page1.items.map((c) => c.id)).toEqual([l1.comment.id, l1Second.comment.id]);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.totalCommentsCount).toBe(6);

    // Verify nested 3-level assembly on first root and zero email leakage
    expect(page1.items[0]?.replies).toHaveLength(1);
    expect(page1.items[0]?.replies[0]?.id).toBe(l2.comment.id);
    expect(page1.items[0]?.replies[0]?.replies.map((r) => r.id)).toEqual([
      l3First.comment.id,
      l3FromL3.comment.id,
    ]);
    expect(JSON.stringify(page1)).not.toContain('@private-test.example.com');

    const page2 = await listPostComments({ db }, postA.id, null, {
      cursor: page1.nextCursor!,
      limit: 2,
    });
    expect(page2.items.map((c) => c.id)).toEqual([l1Third.comment.id]);
    expect(page2.nextCursor).toBeNull();

    // Malformed cursor rejected with 400
    await expect(
      listPostComments({ db }, postA.id, null, { cursor: 'not-a-valid-cursor' }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('enforces O(1) subtree repliesDisabled across L1/L2/L3 for other users while allowing the locking author to reply or re-enable', async () => {
    const postOwner = await seedUser({ username: `p4o2_${runId}`, name: 'Owner Lock' });
    const alice = await seedUser({ username: `p4a2_${runId}`, name: 'Alice Lock' });
    const bob = await seedUser({ username: `p4b2_${runId}`, name: 'Bob Lock' });
    const carol = await seedUser({ username: `p4c2_${runId}`, name: 'Carol Lock' });

    const post = await createPost({ db }, postOwner.id, { content: 'Lock test post', visibility: 'PUBLIC' });

    const l1 = await createComment({ db }, alice.id, post.id, { content: 'Alice L1' });
    const l2 = await createComment({ db }, bob.id, post.id, {
      content: 'Bob L2',
      parentCommentId: l1.comment.id,
    });
    const l3 = await createComment({ db }, carol.id, post.id, {
      content: 'Carol L3',
      parentCommentId: l2.comment.id,
    });

    // Non-authors (including the post author!) cannot toggle repliesDisabled
    await expect(
      setCommentRepliesDisabled({ db }, postOwner.id, l1.comment.id, true),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      setCommentRepliesDisabled({ db }, bob.id, l1.comment.id, true),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Alice disables replies on L1 (does not set editedAt)
    const locked = await setCommentRepliesDisabled({ db }, alice.id, l1.comment.id, true);
    expect(locked.comment.repliesDisabled).toBe(true);
    expect(locked.comment.editedAt).toBeNull();

    // Direct API/service bypass attempts by Bob, Carol, and even Post Owner against L1, L2, and L3 ALL fail with 403
    for (const actor of [bob.id, carol.id, postOwner.id]) {
      for (const targetId of [l1.comment.id, l2.comment.id, l3.comment.id]) {
        await expect(
          createComment({ db }, actor, post.id, {
            content: 'Bypass attempt',
            parentCommentId: targetId,
          }),
        ).rejects.toMatchObject({ statusCode: 403 });
      }
    }

    // Verify computed thread lock flags for Bob vs Alice
    const treeForBob = await listPostComments({ db }, post.id, bob.id);
    expect(treeForBob.items[0]?.isReplyLockedForViewer).toBe(true);
    expect(treeForBob.items[0]?.replies[0]?.isReplyLockedForViewer).toBe(true);
    expect(treeForBob.items[0]?.replies[0]?.replies[0]?.isReplyLockedForViewer).toBe(true);

    const treeForAlice = await listPostComments({ db }, post.id, alice.id);
    expect(treeForAlice.items[0]?.effectiveRepliesDisabled).toBe(true);
    expect(treeForAlice.items[0]?.isReplyLockedForViewer).toBe(false);
    expect(treeForAlice.items[0]?.replies[0]?.isReplyLockedForViewer).toBe(false);

    // Alice (the locking author) can still reply to L1 and L2
    const aliceReply = await createComment({ db }, alice.id, post.id, {
      content: 'Author follow-up while locked',
      parentCommentId: l2.comment.id,
    });
    expect(aliceReply.comment.depth).toBe(3);

    // Alice re-enables replies -> Bob can now reply again
    await setCommentRepliesDisabled({ db }, alice.id, l1.comment.id, false);
    const bobAfterUnlock = await createComment({ db }, bob.id, post.id, {
      content: 'Bob after unlock',
      parentCommentId: l3.comment.id,
    });
    expect(bobAfterUnlock.comment.depth).toBe(3);

    // Level-3 author Carol locks her own L3 comment -> Bob targeting L3 directly gets 403
    await setCommentRepliesDisabled({ db }, carol.id, l3.comment.id, true);
    await expect(
      createComment({ db }, bob.id, post.id, {
        content: 'Targeting locked L3',
        parentCommentId: l3.comment.id,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('enforces author-only edit, idempotent comment likes, post+comment author delete, soft-delete placeholder, and orphaned tombstone pruning', async () => {
    const postOwner = await seedUser({ username: `p4o3_${runId}`, name: 'Owner Delete' });
    const alice = await seedUser({ username: `p4a3_${runId}`, name: 'Alice Delete' });
    const bob = await seedUser({ username: `p4b3_${runId}`, name: 'Bob Delete' });
    const bystander = await seedUser({ username: `p4x3_${runId}`, name: 'Bystander' });

    const post = await createPost({ db }, postOwner.id, { content: 'Delete test post', visibility: 'PUBLIC' });

    const l1 = await createComment({ db }, alice.id, post.id, { content: 'Original L1' });
    const l2 = await createComment({ db }, bob.id, post.id, {
      content: 'Bob L2 child',
      parentCommentId: l1.comment.id,
    });

    // Author-only edit: postOwner and bob receive 403; alice succeeds with editedAt set
    await expect(
      editComment({ db }, postOwner.id, l1.comment.id, { content: 'Post owner hack' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      editComment({ db }, bob.id, l1.comment.id, { content: 'Bob hack' }),
    ).rejects.toMatchObject({ statusCode: 403 });

    const edited = await editComment({ db }, alice.id, l1.comment.id, { content: 'Edited L1' });
    expect(edited.comment.content).toBe('Edited L1');
    expect(edited.comment.editedAt).toBeTruthy();

    // Idempotent Like & Unlike
    const like1 = await likeComment({ db }, bob.id, l1.comment.id);
    expect(like1).toEqual({ commentId: l1.comment.id, liked: true, likesCount: 1 });
    const likeDup = await likeComment({ db }, bob.id, l1.comment.id);
    expect(likeDup).toEqual({ commentId: l1.comment.id, liked: true, likesCount: 1 });
    const unlike1 = await unlikeComment({ db }, bob.id, l1.comment.id);
    expect(unlike1).toEqual({ commentId: l1.comment.id, liked: false, likesCount: 0 });
    await likeComment({ db }, bob.id, l1.comment.id); // re-like before soft-delete to verify likes are cleared

    // Bystander cannot delete
    await expect(deleteComment({ db }, bystander.id, l1.comment.id)).rejects.toMatchObject({
      statusCode: 403,
    });

    // Alice deletes parent comment L1 (has child L2) -> SOFT_DELETED, likes cleared, post active count decremented
    const softRes = await deleteComment({ db }, alice.id, l1.comment.id);
    expect(softRes.mode).toBe('SOFT_DELETED');
    if (softRes.mode === 'SOFT_DELETED') {
      expect(softRes.comment.isDeleted).toBe(true);
      expect(softRes.comment.content).toBeNull();
      expect(softRes.comment.author).toBeNull();
      expect(softRes.comment.likesCount).toBe(0);
      expect(softRes.postCommentsCount).toBe(1);
    }

    // Active post count in hydratePosts reflects 1 active comment (not 2)
    const hydratedPost = await getPostByIdForViewer({ db }, post.id, postOwner.id);
    expect(hydratedPost?.counts.comments).toBe(1);

    // Replying, liking, editing, or deleting the soft-deleted placeholder fails with 400
    await expect(
      createComment({ db }, bob.id, post.id, { content: 'Reply to ghost', parentCommentId: l1.comment.id }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(likeComment({ db }, bob.id, l1.comment.id)).rejects.toMatchObject({ statusCode: 400 });
    await expect(editComment({ db }, alice.id, l1.comment.id, { content: 'Edit ghost' })).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(deleteComment({ db }, postOwner.id, l1.comment.id)).rejects.toMatchObject({
      statusCode: 400,
    });

    // Post author deletes Bob's leaf reply L2 -> HARD_DELETED + prunes now-childless soft-deleted L1!
    const hardRes = await deleteComment({ db }, postOwner.id, l2.comment.id);
    expect(hardRes).toEqual({
      mode: 'HARD_DELETED',
      commentId: l2.comment.id,
      prunedAncestorIds: [l1.comment.id],
      postCommentsCount: 0,
    });

    const afterPrune = await listPostComments({ db }, post.id, postOwner.id);
    expect(afterPrune.items).toHaveLength(0);
    expect(afterPrune.totalCommentsCount).toBe(0);
  });

  it('enforces post visibility boundaries (FRIENDS/ONLY_ME -> 404) and Redis rate limiting on comment create & like', async () => {
    const author = await seedUser({ username: `p4a4_${runId}`, name: 'Visibility Author' });
    const friend = await seedUser({ username: `p4f4_${runId}`, name: 'Accepted Friend' });
    const follower = await seedUser({ username: `p4fl4_${runId}`, name: 'Follower Only' });
    const stranger = await seedUser({ username: `p4s4_${runId}`, name: 'Stranger' });

    await sendFriendRequest({ db }, author.id, friend.id);
    await acceptFriendRequest({ db }, friend.id, author.id);
    await followUser({ db }, follower.id, author.id);

    const friendsPost = await createPost({ db }, author.id, { content: 'Friends only', visibility: 'FRIENDS' });
    const onlyMePost = await createPost({ db }, author.id, { content: 'Private', visibility: 'ONLY_ME' });

    // Friend can comment on FRIENDS post; follower, stranger, and unauth get 404
    const friendComment = await createComment({ db }, friend.id, friendsPost.id, {
      content: 'Hi friend!',
    });
    expect(friendComment.comment.content).toBe('Hi friend!');

    for (const deniedViewer of [null, follower.id, stranger.id]) {
      await expect(listPostComments({ db }, friendsPost.id, deniedViewer)).rejects.toMatchObject({
        statusCode: 404,
      });
    }
    await expect(
      createComment({ db }, follower.id, friendsPost.id, { content: 'Follower blocked' }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(likeComment({ db }, follower.id, friendComment.comment.id)).rejects.toMatchObject({
      statusCode: 404,
    });

    // ONLY_ME post rejects even accepted friends with 404
    await expect(listPostComments({ db }, onlyMePost.id, friend.id)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      createComment({ db }, friend.id, onlyMePost.id, { content: 'Blocked on ONLY_ME' }),
    ).rejects.toMatchObject({ statusCode: 404 });

    // Redis rate limiting enforcement (tight test policy)
    const createPolicy = { scope: 'comments:create', limit: 2, windowSeconds: 60, failureMode: 'open' as const };
    const likePolicy = { scope: 'comments:likes', limit: 2, windowSeconds: 60, failureMode: 'open' as const };
    const rlDeps = { db, redis, keyPrefix, createRateLimitPolicy: createPolicy, likeRateLimitPolicy: likePolicy };

    const c1 = await createComment(rlDeps, author.id, onlyMePost.id, { content: 'RL 1' });
    await createComment(rlDeps, author.id, onlyMePost.id, { content: 'RL 2' });
    await expect(
      createComment(rlDeps, author.id, onlyMePost.id, { content: 'RL 3 blocked' }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.statusCode === 429 && Boolean(err.headers?.['Retry-After']));

    await likeComment(rlDeps, author.id, c1.comment.id);
    await unlikeComment(rlDeps, author.id, c1.comment.id);
    await expect(
      likeComment(rlDeps, author.id, c1.comment.id),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.statusCode === 429);
  });
});
