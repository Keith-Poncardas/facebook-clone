import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CODES, sendMessageSchema } from '@repo/shared';
import { createLogger } from '@repo/shared/server';
import { createRateLimitResponse, handleApiError } from '../lib/api-error';

describe('@repo/web sanitized API error & rate-limit responses', () => {
  it('returns HTTP 429 with Retry-After, X-RateLimit-*, and Cache-Control: no-store', async () => {
    const response = createRateLimitResponse({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetAt: 1_700_000_900,
      retryAfterSeconds: 37,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('37');
    expect(response.headers.get('X-RateLimit-Limit')).toBe('10');
    expect(response.headers.get('X-RateLimit-Remaining')).toBe('0');
    expect(response.headers.get('X-RateLimit-Reset')).toBe('1700000900');
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const body = (await response.json()) as {
      error: { code: string; message: string; retryAfter?: number };
    };
    expect(body).toEqual({
      error: {
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Too many requests. Please try again later.',
        retryAfter: 37,
      },
    });
  });

  it('sanitizes ZodError and AppError cleanly via handleApiError', async () => {
    const logs: string[] = [];
    const logger = createLogger('test-web-api', { write: (line) => logs.push(line) });

    const parsed = sendMessageSchema.safeParse({ body: '', attachments: ['x.png'] });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const zodRes = handleApiError(parsed.error, {
      route: '/api/messages',
      method: 'POST',
      logger,
    });
    expect(zodRes.status).toBe(400);
    expect(zodRes.headers.get('Cache-Control')).toBe('no-store');
    const zodBody = (await zodRes.json()) as { error: { code: string; details?: unknown[] } };
    expect(zodBody.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(zodBody.error.details?.length).toBeGreaterThan(0);

    const forbiddenRes = handleApiError(AppError.forbidden('Replies are disabled.'), {
      route: '/api/comments',
      method: 'POST',
      logger,
    });
    expect(forbiddenRes.status).toBe(403);
    const forbiddenBody = (await forbiddenRes.json()) as {
      error: { code: string; message: string };
    };
    expect(forbiddenBody.error).toEqual({
      code: ERROR_CODES.FORBIDDEN,
      message: 'Replies are disabled.',
    });
  });

  it('strips stack traces, SQL queries, and credentials from unhandled DB errors', async () => {
    const logs: string[] = [];
    const logger = createLogger('test-web-api', { write: (line) => logs.push(line) });

    const dbError = Object.assign(
      new Error(
        'connection error to postgresql://postgres:supersecret@localhost:5432/facebook_clone: relation "posts" failed',
      ),
      {
        code: '42P01',
        query: 'SELECT * FROM posts WHERE author_id = $1',
        constraint: 'posts_author_fk',
      },
    );

    const res = handleApiError(dbError, {
      route: '/api/posts',
      method: 'GET',
      requestId: 'req_123',
      logger,
    });

    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        message: 'An unexpected error occurred.',
      },
    });
    expect(text).not.toContain('SELECT * FROM posts');
    expect(text).not.toContain('posts_author_fk');
    expect(text).not.toContain('supersecret');
    expect(text).not.toContain('42P01');

    // Server log also redacts the embedded PostgreSQL password
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain('supersecret');
    expect(logs[0]).toContain('postgresql://***@localhost:5432/facebook_clone');
  });
});
