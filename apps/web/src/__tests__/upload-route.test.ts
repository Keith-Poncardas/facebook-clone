// @vitest-environment node
import { AppError, LIMITS } from '@repo/shared';
import { type RateLimitRedisEvaluator } from '@repo/shared/server';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import { createUploadRouteHandler } from '@/lib/upload-route-handler';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);

const mockSession: ActiveSession = {
  session: {
    id: '0195b6c1-0000-7000-8000-000000000001',
    userId: '0195b6c1-0000-7000-8000-000000000002',
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  },
  user: {
    id: '0195b6c1-0000-7000-8000-000000000002',
    name: 'Uploader User',
    email: 'uploader@example.com',
    username: 'uploader_user',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

function makeAllowingRedis(): RateLimitRedisEvaluator {
  return {
    eval: vi.fn(async () => [1, 19, Date.now() + 600_000, 0]),
  };
}

function makeUploadRequest(formData: FormData, extraHeaders?: Record<string, string>): Request {
  return new Request('http://localhost:3000/api/uploads', {
    method: 'POST',
    headers: {
      origin: 'http://localhost:3000',
      ...extraHeaders,
    },
    body: formData,
  });
}

describe('POST /api/uploads route handler security & contract tests', () => {
  it('rejects cross-origin CSRF (403) and unauthenticated (401) requests before Cloudinary', async () => {
    const uploadImage = vi.fn();
    const csrfBlockedHandler = createUploadRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Cross-origin blocked.');
      },
      requireSession: vi.fn(async () => mockSession),
      getRedis: makeAllowingRedis,
      uploadImage,
    });

    const form = new FormData();
    form.append('purpose', 'POST_IMAGE');
    form.append('file', new File([JPEG_BYTES], 'photo.jpg', { type: 'image/jpeg' }));

    const csrfRes = await csrfBlockedHandler(makeUploadRequest(form));
    expect(csrfRes.status).toBe(403);
    expect(csrfRes.headers.get('cache-control')).toBe('no-store');
    expect(uploadImage).not.toHaveBeenCalled();

    const unauthHandler = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => {
        throw AppError.unauthorized('Authentication required.');
      }),
      getRedis: makeAllowingRedis,
      uploadImage,
    });

    const unauthRes = await unauthHandler(makeUploadRequest(form));
    expect(unauthRes.status).toBe(401);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('enforces Redis upload rate limiting (429 + Retry-After) and fails closed (503) when Redis fails', async () => {
    const uploadImage = vi.fn();
    const throttledRedis: RateLimitRedisEvaluator = {
      eval: vi.fn(async () => [0, 0, Date.now() + 45_000, 45_000]),
    };

    const throttledHandler = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      getRedis: () => throttledRedis,
      uploadImage,
    });

    const form = new FormData();
    form.append('purpose', 'POST_IMAGE');
    form.append('file', new File([JPEG_BYTES], 'photo.jpg', { type: 'image/jpeg' }));

    const rlRes = await throttledHandler(makeUploadRequest(form));
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('retry-after')).toBe('45');
    expect(rlRes.headers.get('x-ratelimit-limit')).toBe('20');
    expect(uploadImage).not.toHaveBeenCalled();

    const brokenRedis: RateLimitRedisEvaluator = {
      eval: vi.fn(async () => {
        throw new Error('Redis connection refused');
      }),
    };
    const failClosedHandler = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      getRedis: () => brokenRedis,
      uploadImage,
    });

    const failClosedRes = await failClosedHandler(makeUploadRequest(form));
    expect(failClosedRes.status).toBe(503);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('rejects multi-file requests (400), spoofed files (415), GIF avatars (415), and oversized files (413) before Cloudinary', async () => {
    const uploadImage = vi.fn();
    const POST = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      getRedis: makeAllowingRedis,
      uploadImage,
    });

    // 1. Multi-file upload -> 400
    const multiForm = new FormData();
    multiForm.append('purpose', 'POST_IMAGE');
    multiForm.append('file', new File([JPEG_BYTES], '1.jpg', { type: 'image/jpeg' }));
    multiForm.append('file', new File([JPEG_BYTES], '2.jpg', { type: 'image/jpeg' }));
    const multiRes = await POST(makeUploadRequest(multiForm));
    expect(multiRes.status).toBe(400);

    // 2. Spoofed HTML renamed to .jpg -> 415
    const spoofForm = new FormData();
    spoofForm.append('purpose', 'POST_IMAGE');
    spoofForm.append(
      'file',
      new File(['<html><script>alert(1)</script></html>'], 'evil.jpg', { type: 'image/jpeg' }),
    );
    const spoofRes = await POST(makeUploadRequest(spoofForm));
    expect(spoofRes.status).toBe(415);

    // 3. GIF avatar -> 415
    const gifAvatarForm = new FormData();
    gifAvatarForm.append('purpose', 'AVATAR');
    gifAvatarForm.append('file', new File([GIF_BYTES], 'anim.gif', { type: 'image/gif' }));
    const gifAvatarRes = await POST(makeUploadRequest(gifAvatarForm));
    expect(gifAvatarRes.status).toBe(415);

    // 4. Oversized avatar (> 2 MB) -> 413
    const bigAvatarBytes = new Uint8Array(LIMITS.AVATAR_IMAGE_MAX_BYTES + 1);
    bigAvatarBytes[0] = 0xff;
    bigAvatarBytes[1] = 0xd8;
    bigAvatarBytes[2] = 0xff;
    const bigAvatarForm = new FormData();
    bigAvatarForm.append('purpose', 'AVATAR');
    bigAvatarForm.append('file', new File([bigAvatarBytes], 'big.jpg', { type: 'image/jpeg' }));
    const bigAvatarRes = await POST(makeUploadRequest(bigAvatarForm));
    expect(bigAvatarRes.status).toBe(413);

    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('uploads valid image, persists media_assets, returns 201 without cloudinaryPublicId, and rolls back on DB failure', async () => {
    const deleteImage = vi.fn(async () => ({ ok: true }));
    const uploadImage = vi.fn(async () => ({
      cloudinaryPublicId: 'socialbook/posts/user/secret_pub_id_1',
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/photo.jpg',
      width: 800,
      height: 600,
      bytes: JPEG_BYTES.byteLength,
      format: 'jpg',
    }));

    const createdAt = new Date('2026-12-02T04:00:00.000Z');
    const insertMediaAsset = vi.fn(async (input) => ({
      id: '0195b6c1-0000-7000-8000-000000000099',
      purpose: input.purpose,
      secureUrl: input.secureUrl,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      width: input.width,
      height: input.height,
      createdAt,
    }));

    const POST = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      getRedis: makeAllowingRedis,
      uploadImage,
      deleteImage,
      insertMediaAsset,
    });

    const form = new FormData();
    form.append('purpose', 'POST_IMAGE');
    form.append('file', new File([JPEG_BYTES], 'photo.jpg', { type: 'image/jpeg' }));

    const res = await POST(makeUploadRequest(form));
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-ratelimit-limit')).toBe('20');

    const json = (await res.json()) as { asset: Record<string, unknown> };
    expect(json.asset).toEqual({
      id: '0195b6c1-0000-7000-8000-000000000099',
      purpose: 'POST_IMAGE',
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/photo.jpg',
      mimeType: 'image/jpeg',
      byteSize: JPEG_BYTES.byteLength,
      width: 800,
      height: 600,
      createdAt: createdAt.toISOString(),
    });
    expect(json.asset).not.toHaveProperty('cloudinaryPublicId');
    expect(deleteImage).not.toHaveBeenCalled();

    // Verify DB failure triggers best-effort Cloudinary rollback & sanitized 500
    const failingDbHandler = createUploadRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      getRedis: makeAllowingRedis,
      uploadImage,
      deleteImage,
      insertMediaAsset: vi.fn(async () => {
        throw new Error('duplicate key value violates unique constraint "media_assets_pkey"');
      }),
    });

    const form2 = new FormData();
    form2.append('purpose', 'POST_IMAGE');
    form2.append('file', new File([JPEG_BYTES], 'photo.jpg', { type: 'image/jpeg' }));

    const failRes = await failingDbHandler(makeUploadRequest(form2));
    expect(failRes.status).toBe(500);
    expect(deleteImage).toHaveBeenCalledWith('socialbook/posts/user/secret_pub_id_1');
    const failJson = (await failRes.json()) as { error: { message: string } };
    expect(failJson.error.message).not.toContain('media_assets_pkey');
  });
});
