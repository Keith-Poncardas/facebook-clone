import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CODES, sanitizeError, signUpSchema } from '../index.js';

describe('@repo/shared error sanitizer', () => {
  it('serializes AppError instances with safe status, code, message, and headers', () => {
    const err = AppError.rateLimited(42, {
      'X-RateLimit-Limit': '10',
      'X-RateLimit-Remaining': '0',
    });

    const sanitized = sanitizeError(err);
    expect(sanitized.statusCode).toBe(429);
    expect(sanitized.body).toEqual({
      error: {
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Too many requests. Please try again later.',
        retryAfter: 42,
      },
    });
    expect(sanitized.headers).toMatchObject({
      'Retry-After': '42',
      'X-RateLimit-Limit': '10',
      'X-RateLimit-Remaining': '0',
    });
  });

  it('sanitizes ZodError into 400 VALIDATION_ERROR without echoing raw secret inputs', () => {
    const parseResult = signUpSchema.safeParse({
      name: '',
      email: 'not-an-email',
      username: 'BAD USER',
      password: '123',
    });

    expect(parseResult.success).toBe(false);
    if (parseResult.success) return;

    const sanitized = sanitizeError(parseResult.error);
    expect(sanitized.statusCode).toBe(400);
    expect(sanitized.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(sanitized.body.error.details?.length).toBeGreaterThanOrEqual(3);

    const serialized = JSON.stringify(sanitized.body);
    expect(serialized).not.toContain('not-an-email');
    expect(serialized).not.toContain('BAD USER');
    expect(serialized).not.toContain('123');
  });

  it('strips stack traces, SQL queries, constraint names, and internal DB metadata', () => {
    const fakePgError = Object.assign(
      new Error('duplicate key value violates unique constraint "users_email_unique"'),
      {
        code: '23505',
        detail: 'Key (email)=(alice@example.com) already exists.',
        table: 'users',
        constraint: 'users_email_unique',
        query: 'INSERT INTO "users" ("email", "password") VALUES ($1, $2)',
        stack: 'Error: duplicate key\n    at C:\\app\\packages\\db\\src\\client.ts:42:11',
      },
    );

    const sanitized = sanitizeError(fakePgError);
    expect(sanitized.statusCode).toBe(500);
    expect(sanitized.body).toEqual({
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        message: 'An unexpected error occurred.',
      },
    });

    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain('users_email_unique');
    expect(serialized).not.toContain('alice@example.com');
    expect(serialized).not.toContain('INSERT INTO');
    expect(serialized).not.toContain('client.ts');
    expect(serialized).not.toContain('23505');
  });

  it('handles non-Error thrown values safely', () => {
    const sanitized = sanitizeError('SELECT * FROM sessions WHERE token = secret');
    expect(sanitized.statusCode).toBe(500);
    expect(sanitized.body.error.code).toBe(ERROR_CODES.INTERNAL_SERVER_ERROR);
    expect(JSON.stringify(sanitized)).not.toContain('SELECT');
  });
});
