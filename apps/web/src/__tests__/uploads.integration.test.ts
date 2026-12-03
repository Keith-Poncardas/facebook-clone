import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDb,
  eq,
  generateUuidV7,
  mediaAssets,
  migrateDb,
  posts,
  users,
} from '@repo/db';
import { AppError, type PostImageMimeType } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import { toNextJsHandler } from 'better-auth/next-js';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuth } from '@/lib/auth';
import { requireApiSession } from '@/lib/auth-guards';
import { createAuthRouteHandlers } from '@/lib/auth-route-handler';
import { deleteCloudinaryAsset, uploadImageToCloudinary } from '@/lib/cloudinary';
import { isCloudinaryConfigured } from '@/lib/cloudinary-env';
import {
  collectUserMediaPublicIds,
  syncPostMediaAttachments,
  verifyOwnedAvatarAsset,
  verifyOwnedPostAssets,
} from '@/lib/media-assets';
import { createUploadRouteHandler } from '@/lib/upload-route-handler';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for upload integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for upload integration tests.');
}

const runId = randomUUID().slice(0, 8);
const runPrefix = `p2s3_test:${runId}:`;
const testAuthUrl = 'http://localhost:3000';
const testSecret = 'integration_test_secret_at_least_32_characters_long_1234';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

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

describe('Live PostgreSQL + Redis media_assets upload & ownership integration tests', () => {
  const { db, close } = createDb({ connectionUrl: TEST_DATABASE_URL });
  const redis = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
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

  let uploadCounter = 0;
  const uploadStub = vi.fn(async (input: { purpose: string; ownerId: string; bytes: Uint8Array }) => {
    uploadCounter += 1;
    const publicId = `socialbook/${input.purpose.toLowerCase()}/${runId}_${uploadCounter}`;
    return {
      cloudinaryPublicId: publicId,
      secureUrl: `https://res.cloudinary.com/test_cloud/image/upload/v1/${publicId}.jpg`,
      width: 640,
      height: 480,
      bytes: input.bytes.byteLength,
      format: 'jpg',
    };
  });

  const uploadPost = createUploadRouteHandler({
    requireSession: (headers) => requireApiSession(headers, auth),
    getRedis: () => redis,
    rateLimitPolicy: {
      scope: 'uploads',
      limit: 3,
      windowSeconds: 60,
      failureMode: 'closed',
    },
    rateLimitOptions: { keyPrefix: runPrefix },
    uploadImage: uploadStub,
    deleteImage: vi.fn(async () => ({ ok: true })),
    insertMediaAsset: async (input) => {
      const [inserted] = await db
        .insert(mediaAssets)
        .values({
          id: generateUuidV7(),
          ownerId: input.ownerId,
          purpose: input.purpose,
          attachedPostId: null,
          displayOrder: null,
          cloudinaryPublicId: input.cloudinaryPublicId,
          secureUrl: input.secureUrl,
          mimeType: input.mimeType,
          byteSize: input.byteSize,
          width: input.width,
          height: input.height,
        })
        .returning({
          id: mediaAssets.id,
          purpose: mediaAssets.purpose,
          secureUrl: mediaAssets.secureUrl,
          mimeType: mediaAssets.mimeType,
          byteSize: mediaAssets.byteSize,
          width: mediaAssets.width,
          height: mediaAssets.height,
          createdAt: mediaAssets.createdAt,
        });

      return {
        ...inserted!,
        mimeType: inserted!.mimeType as PostImageMimeType,
      };
    },
  });

  const createdUserIds: string[] = [];

  async function registerUser(tag: string): Promise<{ id: string; cookie: string }> {
    const res = await authPost(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.77',
        },
        body: JSON.stringify({
          name: `User ${tag}`,
          username: `${tag}_${runId}`,
          email: `${tag}_${runId}@example.com`,
          password: 'UploadTestPassword123!',
        }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { id: string } };
    createdUserIds.push(body.user.id);
    return { id: body.user.id, cookie: extractCookieHeader(res) };
  }

  async function uploadFile(
    cookie: string,
    purpose: 'POST_IMAGE' | 'AVATAR',
    bytes: Uint8Array<ArrayBuffer>,
    mimeType: string,
    filename: string,
  ): Promise<Response> {
    const form = new FormData();
    form.append('purpose', purpose);
    form.append('file', new File([bytes], filename, { type: mimeType }));

    return uploadPost(
      new Request(`${testAuthUrl}/api/uploads`, {
        method: 'POST',
        headers: {
          origin: testAuthUrl,
          cookie,
        },
        body: form,
      }),
    );
  }

  beforeAll(async () => {
    await migrateDb({ connectionUrl: TEST_DATABASE_URL });
    await redis.connect();
  });

  afterAll(async () => {
    try {
      for (const userId of createdUserIds) {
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

  it('persists media_assets, enforces Redis upload throttling, blocks cross-user hijacking, and reorders/removes post images atomically', async () => {
    const alice = await registerUser('alice');
    const bob = await registerUser('bob');

    // 1. Alice uploads 2 post images and 1 avatar (hits the 3-upload window limit cleanly)
    const resA = await uploadFile(alice.cookie, 'POST_IMAGE', JPEG_BYTES, 'image/jpeg', 'a.jpg');
    expect(resA.status).toBe(201);
    const assetA = ((await resA.json()) as { asset: { id: string } }).asset;

    const resB = await uploadFile(alice.cookie, 'POST_IMAGE', PNG_BYTES, 'image/png', 'b.png');
    expect(resB.status).toBe(201);
    const assetB = ((await resB.json()) as { asset: { id: string } }).asset;

    const resAvatar = await uploadFile(alice.cookie, 'AVATAR', PNG_BYTES, 'image/png', 'av.png');
    expect(resAvatar.status).toBe(201);
    const avatarA = ((await resAvatar.json()) as { asset: { id: string } }).asset;

    // 2. 4th upload for Alice within the window -> HTTP 429 + Retry-After via live Redis
    const callsBeforeThrottle = uploadStub.mock.calls.length;
    const throttledRes = await uploadFile(
      alice.cookie,
      'POST_IMAGE',
      JPEG_BYTES,
      'image/jpeg',
      'c.jpg',
    );
    expect(throttledRes.status).toBe(429);
    expect(Number(throttledRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(uploadStub.mock.calls.length).toBe(callsBeforeThrottle);

    // 3. Avatar ownership verification
    const verifiedAvatar = await verifyOwnedAvatarAsset(db, {
      assetId: avatarA.id,
      ownerId: alice.id,
    });
    expect(verifiedAvatar.purpose).toBe('AVATAR');

    // Bob cannot hijack Alice's avatar -> 403
    await expect(
      verifyOwnedAvatarAsset(db, { assetId: avatarA.id, ownerId: bob.id }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Alice cannot use POST_IMAGE as AVATAR -> 400
    await expect(
      verifyOwnedAvatarAsset(db, { assetId: assetA.id, ownerId: alice.id }),
    ).rejects.toMatchObject({ statusCode: 400 });

    // Nonexistent asset -> 404
    await expect(
      verifyOwnedAvatarAsset(db, { assetId: generateUuidV7(), ownerId: alice.id }),
    ).rejects.toMatchObject({ statusCode: 404 });

    // 4. Cross-user post-image hijacking attempt -> 403
    await expect(
      verifyOwnedPostAssets(db, { assetIds: [assetA.id], ownerId: bob.id }),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Attaching AVATAR to a post -> 400
    await expect(
      verifyOwnedPostAssets(db, { assetIds: [avatarA.id], ownerId: alice.id }),
    ).rejects.toMatchObject({ statusCode: 400 });

    // 5. Create two posts for Alice and verify transactional attachment, conflict, reorder & removal
    const [post1] = await db
      .insert(posts)
      .values({ authorId: alice.id, content: 'Post 1', visibility: 'PUBLIC' })
      .returning();
    const [post2] = await db
      .insert(posts)
      .values({ authorId: alice.id, content: 'Post 2', visibility: 'PUBLIC' })
      .returning();

    const attach1 = await db.transaction((tx) =>
      syncPostMediaAttachments(tx, {
        postId: post1!.id,
        ownerId: alice.id,
        assetIds: [assetA.id, assetB.id],
      }),
    );
    expect(attach1.attachedAssets.map((a) => [a.id, a.displayOrder])).toEqual([
      [assetA.id, 0],
      [assetB.id, 1],
    ]);
    expect(attach1.removedPublicIds).toEqual([]);

    // Trying to attach assetA to post2 -> 409 Conflict
    await expect(
      verifyOwnedPostAssets(db, {
        assetIds: [assetA.id],
        ownerId: alice.id,
        existingPostId: post2!.id,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // Reorder [assetB, assetA] on post1 -> no unique-index collision!
    const reordered = await db.transaction((tx) =>
      syncPostMediaAttachments(tx, {
        postId: post1!.id,
        ownerId: alice.id,
        assetIds: [assetB.id, assetA.id],
      }),
    );
    expect(reordered.attachedAssets.map((a) => [a.id, a.displayOrder])).toEqual([
      [assetB.id, 0],
      [assetA.id, 1],
    ]);
    expect(reordered.removedPublicIds).toEqual([]);

    // Remove assetA from post1 -> deletes DB row & returns cloudinaryPublicId for CDN cleanup
    const afterRemoval = await db.transaction((tx) =>
      syncPostMediaAttachments(tx, {
        postId: post1!.id,
        ownerId: alice.id,
        assetIds: [assetB.id],
      }),
    );
    expect(afterRemoval.attachedAssets.map((a) => [a.id, a.displayOrder])).toEqual([
      [assetB.id, 0],
    ]);
    expect(afterRemoval.removedPublicIds).toHaveLength(1);
    expect(afterRemoval.removedPublicIds[0]).toContain(`socialbook/post_image/${runId}_1`);

    // collectUserMediaPublicIds returns remaining 2 assets (assetB + avatarA)
    const remainingPublicIds = await collectUserMediaPublicIds(db, alice.id);
    expect(remainingPublicIds).toHaveLength(2);
    expect(remainingPublicIds).not.toContain(afterRemoval.removedPublicIds[0]);

    // Sanity check: AppError instances verified above
    expect(AppError.forbidden().statusCode).toBe(403);
  });

  it.runIf(process.env.RUN_LIVE_CLOUDINARY_TEST === 'true' && isCloudinaryConfigured())(
    'performs live signed Cloudinary upload and immediate best-effort destroy round-trip',
    async () => {
      // Minimal valid 1x1 transparent PNG (67 bytes)
      const oneByOnePng = Uint8Array.from(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64',
        ),
      );

      const uploaded = await uploadImageToCloudinary({
        bytes: oneByOnePng,
        mimeType: 'image/png',
        purpose: 'AVATAR',
        ownerId: `smoke_${runId}`,
      });

      try {
        expect(uploaded.secureUrl).toMatch(/^https:\/\/res\.cloudinary\.com\//);
        expect(uploaded.cloudinaryPublicId).toContain(`socialbook/avatars/smoke_${runId}/`);
        expect(uploaded.width).toBe(1);
        expect(uploaded.height).toBe(1);
      } finally {
        const deleted = await deleteCloudinaryAsset(uploaded.cloudinaryPublicId);
        expect(deleted.ok).toBe(true);
      }
    },
  );
});
