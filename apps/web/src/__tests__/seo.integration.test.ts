import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDb,
  eq,
  generateUuidV7,
  inArray,
  migrateDb,
  posts,
  users,
} from '@repo/db';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSitemapEntries } from '@/lib/sitemap';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P6-S1 SEO integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run SEO integration test against non-test database "${dbName}".`);
}

describe('SEO Sitemap PostgreSQL Integration (P6-S1)', () => {
  const { db, close } = createDb({ connectionUrl: TEST_DATABASE_URL });
  const runId = randomUUID().slice(0, 8);
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL });
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await close();
  });

  it('includes public profiles and PUBLIC posts only, excludes FRIENDS/ONLY_ME posts, and updates immediately on visibility changes', async () => {
    const aliceId = generateUuidV7();
    const bobId = generateUuidV7();
    const aliceUsername = `seo_a_${runId}`;
    const bobUsername = `seo_b_${runId}`;
    const aliceEmail = `${aliceUsername}@private-seo.example.com`;
    const bobEmail = `${bobUsername}@private-seo.example.com`;
    createdUserIds.push(aliceId, bobId);

    await db.insert(users).values([
      {
        id: aliceId,
        name: 'Alice SEO',
        email: aliceEmail,
        emailVerified: false,
        username: aliceUsername,
        bio: 'Public profile bio',
      },
      {
        id: bobId,
        name: 'Bob SEO',
        email: bobEmail,
        emailVerified: false,
        username: bobUsername,
        bio: null,
      },
    ]);

    const publicPostId = generateUuidV7();
    const friendsPostId = generateUuidV7();
    const onlyMePostId = generateUuidV7();

    await db.insert(posts).values([
      {
        id: publicPostId,
        authorId: aliceId,
        content: `Public SEO post ${runId}`,
        visibility: 'PUBLIC',
      },
      {
        id: friendsPostId,
        authorId: aliceId,
        content: `Friends-only secret ${runId}`,
        visibility: 'FRIENDS',
      },
      {
        id: onlyMePostId,
        authorId: bobId,
        content: `Only-me private note ${runId}`,
        visibility: 'ONLY_ME',
      },
    ]);

    const siteUrl = 'https://socialbook.test';
    const entries = await buildSitemapEntries({ db, siteUrl });
    const urls = entries.map((entry) => entry.url);
    const serialized = JSON.stringify(entries);

    expect(urls).not.toContain(`${siteUrl}/`);
    expect(urls).toContain(`${siteUrl}/u/${aliceUsername}`);
    expect(urls).toContain(`${siteUrl}/u/${bobUsername}`);
    expect(urls).toContain(`${siteUrl}/posts/${publicPostId}`);

    // Non-public posts must NEVER appear in sitemap.xml
    expect(urls).not.toContain(`${siteUrl}/posts/${friendsPostId}`);
    expect(urls).not.toContain(`${siteUrl}/posts/${onlyMePostId}`);

    // Private fields and private routes must NEVER appear
    expect(serialized).not.toContain(aliceEmail);
    expect(serialized).not.toContain(bobEmail);
    expect(urls.some((url) => /\/(feed|friends|messages|notifications|search|settings|auth|api)\b/.test(url))).toBe(
      false,
    );

    // Changing the PUBLIC post to FRIENDS immediately removes it from sitemap.xml
    await db
      .update(posts)
      .set({ visibility: 'FRIENDS', updatedAt: new Date() })
      .where(eq(posts.id, publicPostId));

    const updatedEntries = await buildSitemapEntries({ db, siteUrl });
    const updatedUrls = updatedEntries.map((entry) => entry.url);
    expect(updatedUrls).not.toContain(`${siteUrl}/posts/${publicPostId}`);
    expect(updatedUrls).toContain(`${siteUrl}/u/${aliceUsername}`);
  });
});
