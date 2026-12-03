import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCloudinarySignature,
  deleteCloudinaryAsset,
  deleteCloudinaryAssetsBestEffort,
  uploadImageToCloudinary,
} from '@/lib/cloudinary';
import {
  assertCloudinaryServerRuntime,
  type CloudinaryEnv,
  isCloudinaryConfigured,
  parseCloudinaryEnv,
} from '@/lib/cloudinary-env';

const TEST_ENV: CloudinaryEnv = {
  CLOUDINARY_CLOUD_NAME: 'demo_cloud',
  CLOUDINARY_API_KEY: 'test_key_123',
  CLOUDINARY_API_SECRET: 'super_secret_do_not_leak_999',
};

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Cloudinary server-only env, signing, upload, deletion & client isolation', () => {
  it('validates Cloudinary env vars without ever echoing secret values', () => {
    expect(parseCloudinaryEnv(TEST_ENV)).toEqual(TEST_ENV);
    expect(isCloudinaryConfigured(TEST_ENV)).toBe(true);
    expect(isCloudinaryConfigured({})).toBe(false);

    let thrownMessage = '';
    try {
      parseCloudinaryEnv({
        CLOUDINARY_CLOUD_NAME: 'bad cloud!',
        CLOUDINARY_API_KEY: 'key',
        CLOUDINARY_API_SECRET: 'secret_value_should_never_echo',
      });
    } catch (error) {
      thrownMessage = (error as Error).message;
    }

    expect(thrownMessage).toContain('CLOUDINARY_CLOUD_NAME');
    expect(thrownMessage).not.toContain('secret_value_should_never_echo');
  });

  it('guards against accidental execution in browser bundles', () => {
    const originalVitest = process.env.VITEST;
    try {
      delete process.env.VITEST;
      expect(() => assertCloudinaryServerRuntime()).toThrow(/never be imported or executed in client code/i);
    } finally {
      process.env.VITEST = originalVitest;
    }
  });

  it('computes Cloudinary SHA-1 signature over alphabetically sorted signed parameters', () => {
    const params = {
      timestamp: '1700000000',
      folder: 'socialbook/posts/user1',
      public_id: 'asset_01',
      ignored: undefined,
      empty: '',
    };

    const expected = createHash('sha1')
      .update(`folder=socialbook/posts/user1&public_id=asset_01&timestamp=1700000000${TEST_ENV.CLOUDINARY_API_SECRET}`)
      .digest('hex');

    expect(buildCloudinarySignature(params, TEST_ENV.CLOUDINARY_API_SECRET)).toBe(expected);
  });

  it('signs and uploads post/avatar images with sanitization transformations and sanitizes upstream failures', async () => {
    let capturedUrl = '';
    let capturedForm: FormData | null = null;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedForm = init?.body as FormData;
      return new Response(
        JSON.stringify({
          public_id: 'socialbook/avatars/user123/0195b6c1-0000-7000-8000-000000000001',
          secure_url:
            'https://res.cloudinary.com/demo_cloud/image/upload/v1700000000/socialbook/avatars/user123/0195b6c1.png',
          width: 256,
          height: 256,
          bytes: 4096,
          format: 'png',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await uploadImageToCloudinary(
      {
        bytes: PNG_BYTES,
        mimeType: 'image/png',
        purpose: 'AVATAR',
        ownerId: 'user-123',
      },
      {
        env: TEST_ENV,
        fetchImpl: mockFetch as unknown as typeof fetch,
        now: () => 1_700_000_000_000,
        generateId: () => '0195b6c1-0000-7000-8000-000000000001',
      },
    );

    expect(capturedUrl).toBe('https://api.cloudinary.com/v1_1/demo_cloud/image/upload');
    expect(capturedForm).not.toBeNull();
    expect(capturedForm!.get('allowed_formats')).toBe('jpg,png,webp');
    expect(capturedForm!.get('folder')).toBe('socialbook/avatars/user-123');
    expect(capturedForm!.get('transformation')).toBe('c_limit,w_512,h_512,q_auto:good');
    expect(capturedForm!.get('api_key')).toBe(TEST_ENV.CLOUDINARY_API_KEY);
    expect(capturedForm!.get('signature')).toBeTruthy();

    expect(result).toEqual({
      cloudinaryPublicId: 'socialbook/avatars/user123/0195b6c1-0000-7000-8000-000000000001',
      secureUrl:
        'https://res.cloudinary.com/demo_cloud/image/upload/v1700000000/socialbook/avatars/user123/0195b6c1.png',
      width: 256,
      height: 256,
      bytes: 4096,
      format: 'png',
    });

    // Upstream 500 -> sanitized 503 AppError without leaking secret
    const failingFetch = vi.fn(async () => new Response('upstream error', { status: 500 }));
    try {
      await uploadImageToCloudinary(
        {
          bytes: PNG_BYTES,
          mimeType: 'image/png',
          purpose: 'POST_IMAGE',
          ownerId: 'user-123',
        },
        {
          env: TEST_ENV,
          fetchImpl: failingFetch as unknown as typeof fetch,
        },
      );
      expect.unreachable('Expected 503 error on upstream failure');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(503);
      expect((error as AppError).message).not.toContain(TEST_ENV.CLOUDINARY_API_SECRET);
    }
  });

  it('performs best-effort asset deletion without throwing on transient CDN failures', async () => {
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: 'ok' }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: 'not found' }), { status: 200 }),
      )
      .mockRejectedValueOnce(new Error('ECONNRESET'));

    const batch = await deleteCloudinaryAssetsBestEffort(
      ['asset_1', 'asset_2', 'asset_3', 'asset_1'],
      {
        env: TEST_ENV,
        fetchImpl: fetchStub as unknown as typeof fetch,
        now: () => 1_700_000_000_000,
      },
    );

    expect(fetchStub).toHaveBeenCalledTimes(3);
    expect(batch.deleted).toEqual(['asset_1', 'asset_2']);
    expect(batch.failed).toEqual([{ publicId: 'asset_3', reason: 'network_error' }]);

    const singleFail = await deleteCloudinaryAsset('asset_4', {
      env: TEST_ENV,
      fetchImpl: vi.fn(async () => new Response('err', { status: 502 })) as unknown as typeof fetch,
    });
    expect(singleFail).toEqual({ ok: false, reason: 'HTTP 502' });
  });

  it('ensures no client component or NEXT_PUBLIC_ variable references Cloudinary secrets or modules', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const webSrcDir = path.resolve(currentDir, '..');
    const allFiles = walkFiles(webSrcDir).filter(
      (filePath) => !filePath.includes(`${path.sep}__tests__${path.sep}`),
    );

    for (const filePath of allFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content, `${filePath} must never use NEXT_PUBLIC_CLOUDINARY_`).not.toContain(
        'NEXT_PUBLIC_CLOUDINARY_',
      );

      const isClientFile =
        filePath.includes(`${path.sep}components${path.sep}`) ||
        /^\s*['"]use client['"]/.test(content);

      if (isClientFile) {
        expect(content, `${filePath} must never import server Cloudinary modules`).not.toMatch(
          /from\s+['"][^'"]*cloudinary/,
        );
        expect(content, `${filePath} must never reference CLOUDINARY_API_SECRET`).not.toContain(
          'CLOUDINARY_API_SECRET',
        );
      }
    }
  });
});
