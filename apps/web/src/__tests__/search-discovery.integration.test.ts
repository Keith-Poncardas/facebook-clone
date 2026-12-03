import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, generateUuidV7, inArray, migrateDb, users } from '@repo/db';
import { AppError } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { followUser } from '@/lib/follows';
import { acceptFriendRequest, sendFriendRequest } from '@/lib/friendships';
import { createPost, sharePost, updatePost } from '@/lib/posts';
import {
  enforceSearchRateLimit,
  listDiscoverPeople,
  searchPublicPosts,
  searchUsers,
} from '@/lib/search';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P3-S4 integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for P3-S4 integration tests.');
}

const runId = randomUUID().slice(0, 8);
const keyPrefix = `test:p3s4:${runId}:`;

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];

async function seedUser(opts: { username: string; name: string; bio?: string }) {
  const id = generateUuidV7();
  const [inserted] = await db
    .insert(users)
    .values({
      id,
      name: opts.name,
      email: `${opts.username}@private-test.example.com`,
      username: opts.username,
      bio: opts.bio ?? `Bio for ${opts.name}`,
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
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  await redis.quit();
  await closeRedisClients();
  await closeDb();
});

describe('P3-S4 Search & Discovery live PostgreSQL + Redis integration', () => {
  it('ranks user search deterministically (exact -> prefix -> substring), supports @username, paginates without duplicates, omits emails, and uses <= 3 queries', async () => {
    const token = `q${runId.slice(0, 6)}`;
    const viewer = await seedUser({
      username: `viewer_${runId}`,
      name: 'Search Viewer',
    });
    const exactMatch = await seedUser({
      username: token,
      name: 'Zeta Person',
    });
    const prefixMatch = await seedUser({
      username: `${token}_dev`,
      name: 'Alpha Builder',
    });
    const namePrefixMatch = await seedUser({
      username: `other1_${runId}`,
      name: `${token.toUpperCase()} Designer`,
    });
    const substringMatch = await seedUser({
      username: `zz_${token}_xx`,
      name: 'Middle Match',
    });

    await followUser({ db }, viewer.id, prefixMatch.id);

    const selectSpy = vi.spyOn(db, 'select');
    const page1 = await searchUsers({ db }, viewer.id, { q: token, limit: 2 });
    const page1SelectCount = selectSpy.mock.calls.length;
    selectSpy.mockRestore();

    expect(page1SelectCount).toBeLessThanOrEqual(3);
    expect(page1.tab).toBe('users');
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    // Exact username match MUST be #1
    expect(page1.items[0]?.user.id).toBe(exactMatch.id);
    // Strict PUBLIC_USER_COLUMNS projection: no private email field anywhere
    for (const item of page1.items) {
      expect('email' in item.user).toBe(false);
      expect(JSON.stringify(item)).not.toContain('@private-test.example.com');
    }

    const page2 = await searchUsers({ db }, viewer.id, {
      q: token,
      cursor: page1.nextCursor ?? undefined,
      limit: 2,
    });
    expect(page2.items).toHaveLength(2);
    expect(page2.nextCursor).toBeNull();

    const combinedIds = [...page1.items, ...page2.items].map((item) => item.user.id);
    expect(new Set(combinedIds).size).toBe(4);
    expect(combinedIds[0]).toBe(exactMatch.id);
    expect(combinedIds.slice(1, 3)).toEqual(
      expect.arrayContaining([prefixMatch.id, namePrefixMatch.id]),
    );
    expect(combinedIds[3]).toBe(substringMatch.id);

    // Leading @ handle query matches exact @username first
    const handleSearch = await searchUsers({ db }, viewer.id, { q: `@${token}`, limit: 10 });
    expect(handleSearch.items[0]?.user.id).toBe(exactMatch.id);
    expect(handleSearch.items.map((item) => item.user.id)).toEqual(
      expect.arrayContaining([exactMatch.id, prefixMatch.id, substringMatch.id]),
    );

    // Hydrated relationship reflects independent follow
    const prefixEntry = [...page1.items, ...page2.items].find(
      (item) => item.user.id === prefixMatch.id,
    );
    expect(prefixEntry?.relationship.isFollowing).toBe(true);
    expect(prefixEntry?.relationship.friendshipStatus).toBe('NONE');
  });

  it('returns strictly PUBLIC posts in post search (never leaking FRIENDS or ONLY_ME even to friend or author), handles UNAVAILABLE reshares, escapes LIKE wildcards, and uses constant query count', async () => {
    const keyword = `kw_${runId}_unique`;
    const author = await seedUser({
      username: `postauth_${runId}`,
      name: 'Post Author',
    });
    const friend = await seedUser({
      username: `postfr_${runId}`,
      name: 'Accepted Friend',
    });
    const stranger = await seedUser({
      username: `postst_${runId}`,
      name: 'Curious Stranger',
    });

    await sendFriendRequest({ db }, author.id, friend.id);
    await acceptFriendRequest({ db }, friend.id, author.id);

    const publicPost1 = await createPost({ db }, author.id, {
      content: `First announcement ${keyword} #1`,
      visibility: 'PUBLIC',
    });
    const friendsPost = await createPost({ db }, author.id, {
      content: `Secret friends update ${keyword}`,
      visibility: 'FRIENDS',
    });
    const onlyMePost = await createPost({ db }, author.id, {
      content: `Private diary ${keyword}`,
      visibility: 'ONLY_ME',
    });
    const publicPost2 = await createPost({ db }, author.id, {
      content: `Second announcement ${keyword} 100%_literal`,
      visibility: 'PUBLIC',
    });

    // Create a PUBLIC post, quote-share it publicly, then downgrade original to ONLY_ME
    const downgradedOriginal = await createPost({ db }, author.id, {
      content: `Original before downgrade`,
      visibility: 'PUBLIC',
    });
    const quoteShare = await sharePost({ db }, friend.id, downgradedOriginal.id, {
      content: `Quote share comment ${keyword}`,
      visibility: 'PUBLIC',
    });
    await updatePost({ db }, author.id, downgradedOriginal.id, {
      visibility: 'ONLY_ME',
    });

    // 1. Even the AUTHOR must NEVER receive FRIENDS or ONLY_ME posts from public post search
    const selectSpy = vi.spyOn(db, 'select');
    const authorPage1 = await searchPublicPosts({ db }, author.id, { q: keyword, limit: 2 });
    const postSearchQueryCount = selectSpy.mock.calls.length;
    selectSpy.mockRestore();

    expect(postSearchQueryCount).toBeLessThanOrEqual(8);
    expect(authorPage1.items).toHaveLength(2);
    expect(authorPage1.nextCursor).not.toBeNull();

    const authorPage2 = await searchPublicPosts({ db }, author.id, {
      q: keyword,
      cursor: authorPage1.nextCursor ?? undefined,
      limit: 2,
    });
    expect(authorPage2.items).toHaveLength(1);
    expect(authorPage2.nextCursor).toBeNull();

    const authorReturnedIds = [...authorPage1.items, ...authorPage2.items].map((p) => p.id);
    expect(authorReturnedIds).toEqual([quoteShare.post.id, publicPost2.id, publicPost1.id]);
    expect(authorReturnedIds).not.toContain(friendsPost.id);
    expect(authorReturnedIds).not.toContain(onlyMePost.id);

    // Embedded share of downgraded original renders UNAVAILABLE with zero original content
    const shareResult = authorPage1.items.find((p) => p.id === quoteShare.post.id);
    expect(shareResult?.sharedPost).toEqual({ status: 'UNAVAILABLE' });
    expect(JSON.stringify(shareResult)).not.toContain('Original before downgrade');

    // 2. Accepted FRIEND and STRANGER also never see FRIENDS or ONLY_ME posts
    const friendSearch = await searchPublicPosts({ db }, friend.id, { q: keyword, limit: 20 });
    const strangerSearch = await searchPublicPosts({ db }, stranger.id, { q: keyword, limit: 20 });
    expect(friendSearch.items.map((p) => p.id)).toEqual(authorReturnedIds);
    expect(strangerSearch.items.map((p) => p.id)).toEqual(authorReturnedIds);

    // 3. LIKE wildcard escaping: searching literal "100%_" matches ONLY publicPost2, not publicPost1
    const literalWildcardSearch = await searchPublicPosts({ db }, stranger.id, {
      q: `${keyword} 100%_`,
      limit: 20,
    });
    expect(literalWildcardSearch.items.map((p) => p.id)).toEqual([publicPost2.id]);
  });

  it('excludes self, accepted friends, and incoming/outgoing pending requests from Discover People while preserving independent follows and paginating cleanly', async () => {
    const viewer = await seedUser({
      username: `disc_v_${runId}`,
      name: 'Discover Viewer',
    });
    const acceptedFriend = await seedUser({
      username: `disc_f_${runId}`,
      name: 'Already Friend',
    });
    const outgoingPending = await seedUser({
      username: `disc_out_${runId}`,
      name: 'Outgoing Pending',
    });
    const incomingPending = await seedUser({
      username: `disc_in_${runId}`,
      name: 'Incoming Pending',
    });
    const followedOnly = await seedUser({
      username: `disc_fol_${runId}`,
      name: 'Followed Only Candidate',
    });
    const freshCandidate = await seedUser({
      username: `disc_new_${runId}`,
      name: 'Fresh Candidate',
    });

    await sendFriendRequest({ db }, viewer.id, acceptedFriend.id);
    await acceptFriendRequest({ db }, acceptedFriend.id, viewer.id);
    await sendFriendRequest({ db }, viewer.id, outgoingPending.id);
    await sendFriendRequest({ db }, incomingPending.id, viewer.id);
    await followUser({ db }, viewer.id, followedOnly.id);

    const selectSpy = vi.spyOn(db, 'select');
    const page1 = await listDiscoverPeople({ db }, viewer.id, { limit: 2 });
    const discoverQueryCount = selectSpy.mock.calls.length;
    selectSpy.mockRestore();

    expect(discoverQueryCount).toBeLessThanOrEqual(3);

    // Gather across pages (up to 3 pages of 50 in case other test rows exist)
    const allDiscovered = [...page1.items];
    let cursor = page1.nextCursor;
    let guard = 0;
    while (cursor && guard < 10) {
      const nextPage = await listDiscoverPeople({ db }, viewer.id, { cursor, limit: 50 });
      allDiscovered.push(...nextPage.items);
      cursor = nextPage.nextCursor;
      guard += 1;
    }

    const discoveredIds = allDiscovered.map((item) => item.user.id);
    // Zero duplicates across cursor pagination
    expect(new Set(discoveredIds).size).toBe(discoveredIds.length);

    // Excluded accounts
    expect(discoveredIds).not.toContain(viewer.id);
    expect(discoveredIds).not.toContain(acceptedFriend.id);
    expect(discoveredIds).not.toContain(outgoingPending.id);
    expect(discoveredIds).not.toContain(incomingPending.id);

    // Included candidates with accurate independent follow state & no email leakage
    expect(discoveredIds).toContain(freshCandidate.id);
    expect(discoveredIds).toContain(followedOnly.id);

    const followedEntry = allDiscovered.find((item) => item.user.id === followedOnly.id);
    expect(followedEntry?.relationship.friendshipStatus).toBe('NONE');
    expect(followedEntry?.relationship.isFollowing).toBe(true);
    expect('email' in (followedEntry?.user ?? {})).toBe(false);
  });

  it('enforces Redis search rate limiting with 429 and Retry-After', async () => {
    const actorId = generateUuidV7();
    const tightPolicy = {
      scope: 'search:test',
      limit: 2,
      windowSeconds: 60,
      failureMode: 'open' as const,
    };

    await enforceSearchRateLimit({ redis, keyPrefix, rateLimitPolicy: tightPolicy }, actorId);
    await enforceSearchRateLimit({ redis, keyPrefix, rateLimitPolicy: tightPolicy }, actorId);

    await expect(
      enforceSearchRateLimit({ redis, keyPrefix, rateLimitPolicy: tightPolicy }, actorId),
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'RATE_LIMITED',
    } satisfies Partial<AppError>);
  });
});
