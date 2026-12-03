import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accounts, createDb, eq, migrateDb, sessions, users } from '@repo/db';
import { AppError, USERNAME_REGEX } from '@repo/shared';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import { toNextJsHandler } from 'better-auth/next-js';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '@/lib/auth';
import { requireApiSession } from '@/lib/auth-guards';
import { createAuthRouteHandlers } from '@/lib/auth-route-handler';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for auth integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for auth integration tests.');
}

const runId = randomUUID().slice(0, 8);
const runPrefix = `p2s1_test:${runId}:`;
const testAuthUrl = 'http://localhost:3000';
const testSecret = 'integration_test_secret_at_least_32_characters_long_1234';

function extractCookieHeader(response: Response): { rawSetCookies: string[]; cookieHeader: string } {
  const headersWithGetSetCookie = response.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const rawSetCookies = headersWithGetSetCookie.getSetCookie
    ? headersWithGetSetCookie.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''].filter(Boolean);

  const pairs = rawSetCookies
    .map((cookie) => cookie.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair));

  return { rawSetCookies, cookieHeader: pairs.join('; ') };
}

describe('Live Better Auth + PostgreSQL + Redis integration tests', () => {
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

  const { POST } = createAuthRouteHandlers({
    getHandlers: () => toNextJsHandler(auth),
    getRedis: () => redis,
    rateLimitOptions: { keyPrefix: runPrefix },
    policies: {
      signIn: { scope: 'auth:signin', limit: 3, windowSeconds: 60, failureMode: 'closed' },
      signUp: { scope: 'auth:signup', limit: 5, windowSeconds: 60, failureMode: 'closed' },
    },
  });

  const createdUserIds: string[] = [];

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

  it('registers, hashes password, caches session in Redis, sets HttpOnly/SameSite=Lax cookie, and revokes on sign-out', async () => {
    const email = `alice_${runId}@example.com`;
    const username = `alice_${runId}`;
    const plaintextPassword = 'SuperSecurePassword123!';

    const signUpRes = await POST(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.10',
        },
        body: JSON.stringify({
          name: 'Alice Integration',
          username,
          email,
          password: plaintextPassword,
        }),
      }),
    );

    expect(signUpRes.status).toBe(200);
    const signUpBody = (await signUpRes.json()) as {
      user: { id: string; username: string; email: string };
    };
    expect(signUpBody.user.username).toBe(username);
    createdUserIds.push(signUpBody.user.id);

    // Verify password is stored hashed in PostgreSQL (never plaintext)
    const accountRows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, signUpBody.user.id));
    expect(accountRows).toHaveLength(1);
    expect(accountRows[0]?.password).toBeTruthy();
    expect(accountRows[0]?.password).not.toBe(plaintextPassword);

    // Verify HttpOnly + SameSite=Lax cookie flags
    const { rawSetCookies, cookieHeader } = extractCookieHeader(signUpRes);
    expect(rawSetCookies.length).toBeGreaterThan(0);
    expect(rawSetCookies.some((c) => /httponly/i.test(c))).toBe(true);
    expect(rawSetCookies.some((c) => /samesite=lax/i.test(c))).toBe(true);

    // Verify session exists in both PostgreSQL and Redis secondary cache
    const pgSessions = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, signUpBody.user.id));
    expect(pgSessions.length).toBeGreaterThanOrEqual(1);

    const cachedKeysBeforeLogout = await redis.keys(`${runPrefix}ba:session:*`);
    expect(cachedKeysBeforeLogout.length).toBeGreaterThan(0);

    // Verify requireApiSession succeeds with valid session cookie
    const active = await requireApiSession(
      new Headers({ cookie: cookieHeader }),
      auth,
    );
    expect(active.user.id).toBe(signUpBody.user.id);
    expect(active.user.username).toBe(username);

    // Sign out and verify immediate revocation in PostgreSQL and Redis
    const signOutRes = await POST(
      new Request(`${testAuthUrl}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          cookie: cookieHeader,
        },
        body: JSON.stringify({}),
      }),
    );
    expect(signOutRes.status).toBe(200);

    const pgSessionsAfterLogout = await db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, signUpBody.user.id));
    expect(pgSessionsAfterLogout).toHaveLength(0);

    let unauthErr: unknown;
    try {
      await requireApiSession(new Headers({ cookie: cookieHeader }), auth);
    } catch (error) {
      unauthErr = error;
    }
    expect(unauthErr).toBeInstanceOf(AppError);
    expect((unauthErr as AppError).statusCode).toBe(401);
  });

  it('auto-generates unique URL-safe handles when username is omitted (OAuth user creation flow)', async () => {
    const email1 = `oauth1_${runId}@example.com`;
    const email2 = `oauth2_${runId}@example.com`;

    const res1 = await POST(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.20',
        },
        body: JSON.stringify({
          name: `OAuth User ${runId}`,
          email: email1,
          password: 'OAuthFallbackPassword123!',
        }),
      }),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { user: { id: string; username: string } };
    createdUserIds.push(body1.user.id);
    expect(USERNAME_REGEX.test(body1.user.username)).toBe(true);

    // Second user with the exact same display name must get a distinct valid handle
    const res2 = await POST(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.21',
        },
        body: JSON.stringify({
          name: `OAuth User ${runId}`,
          email: email2,
          password: 'OAuthFallbackPassword123!',
        }),
      }),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { user: { id: string; username: string } };
    createdUserIds.push(body2.user.id);
    expect(USERNAME_REGEX.test(body2.user.username)).toBe(true);
    expect(body2.user.username).not.toBe(body1.user.username);
  });

  it('throttles brute-force sign-in attempts via live Redis returning HTTP 429 and Retry-After', async () => {
    const attackerIp = '198.51.100.99';
    const makeBadLogin = () =>
      POST(
        new Request(`${testAuthUrl}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: testAuthUrl,
            'x-forwarded-for': attackerIp,
          },
          body: JSON.stringify({
            email: `nonexistent_${runId}@example.com`,
            password: 'wrong-password-123',
          }),
        }),
      );

    // First 3 attempts reach Better Auth (401 invalid credentials)
    for (let i = 0; i < 3; i += 1) {
      const attempt = await makeBadLogin();
      expect(attempt.status).toBe(401);
    }

    // 4th attempt is blocked by Redis rate limiter with 429 + Retry-After
    const throttled = await makeBadLogin();
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(throttled.headers.get('X-RateLimit-Limit')).toBe('3');
    expect(throttled.headers.get('X-RateLimit-Remaining')).toBe('0');
  });
});
