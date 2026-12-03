import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, eq, migrateDb, users } from '@repo/db';
import { closeRedisClients, createRedisClient } from '@repo/shared/server';
import { toNextJsHandler } from 'better-auth/next-js';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuth } from '@/lib/auth';
import { requireApiSession } from '@/lib/auth-guards';
import { createAuthRouteHandlers } from '@/lib/auth-route-handler';
import {
  createThemeRouteHandler,
  syncUserThemeInSessionCache,
} from '@/lib/theme-route-handler';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for theme integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for theme integration tests.');
}

const runId = randomUUID().slice(0, 8);
const runPrefix = `p2s2_test:${runId}:`;
const testAuthUrl = 'http://localhost:3000';
const testSecret = 'integration_test_secret_at_least_32_characters_long_1234';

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

describe('Live PATCH /api/me/theme PostgreSQL + Redis session sync integration', () => {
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

  const patchTheme = createThemeRouteHandler({
    requireSession: (headers) => requireApiSession(headers, auth),
    updateUserTheme: async (userId, themePreference) => {
      await db
        .update(users)
        .set({ themePreference, updatedAt: new Date() })
        .where(eq(users.id, userId));
    },
    syncSessionCache: async (userId, themePreference) => {
      await syncUserThemeInSessionCache(db, redis, userId, themePreference, {
        keyPrefix: runPrefix,
      });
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

  it('persists users.theme_preference in PostgreSQL and keeps Redis-cached session reads immediately consistent', async () => {
    const email = `theme_${runId}@example.com`;
    const username = `theme_${runId}`;

    const signUpRes = await authPost(
      new Request(`${testAuthUrl}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          'x-forwarded-for': '198.51.100.42',
        },
        body: JSON.stringify({
          name: 'Theme Tester',
          username,
          email,
          password: 'ThemePassword123!',
        }),
      }),
    );

    expect(signUpRes.status).toBe(200);
    const signUpBody = (await signUpRes.json()) as { user: { id: string } };
    createdUserIds.push(signUpBody.user.id);
    const cookieHeader = extractCookieHeader(signUpRes);

    // 1. Default themePreference is 'system'
    const initialSession = await requireApiSession(new Headers({ cookie: cookieHeader }), auth);
    expect(initialSession.user.themePreference).toBe('system');

    // 2. PATCH /api/me/theme -> 'dark'
    const darkRes = await patchTheme(
      new Request(`${testAuthUrl}/api/me/theme`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          cookie: cookieHeader,
        },
        body: JSON.stringify({ themePreference: 'dark' }),
      }),
    );
    expect(darkRes.status).toBe(200);
    expect(darkRes.headers.get('cache-control')).toBe('no-store');
    expect(darkRes.headers.get('set-cookie')).toContain('sb_theme=dark');

    // Verify PostgreSQL row updated
    const [dbUserDark] = await db
      .select({ themePreference: users.themePreference })
      .from(users)
      .where(eq(users.id, signUpBody.user.id));
    expect(dbUserDark?.themePreference).toBe('dark');

    // Verify immediate session read reflects 'dark' (Redis cache updated without logging user out)
    const afterDarkSession = await requireApiSession(new Headers({ cookie: cookieHeader }), auth);
    expect(afterDarkSession.user.themePreference).toBe('dark');

    // 3. Cross-origin CSRF attempt is rejected and leaves DB untouched
    const csrfRes = await patchTheme(
      new Request(`${testAuthUrl}/api/me/theme`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://malicious.example',
          cookie: cookieHeader,
        },
        body: JSON.stringify({ themePreference: 'light' }),
      }),
    );
    expect(csrfRes.status).toBe(403);

    const [dbUserStillDark] = await db
      .select({ themePreference: users.themePreference })
      .from(users)
      .where(eq(users.id, signUpBody.user.id));
    expect(dbUserStillDark?.themePreference).toBe('dark');

    // 4. PATCH /api/me/theme -> 'light'
    const lightRes = await patchTheme(
      new Request(`${testAuthUrl}/api/me/theme`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: testAuthUrl,
          cookie: cookieHeader,
        },
        body: JSON.stringify({ themePreference: 'light' }),
      }),
    );
    expect(lightRes.status).toBe(200);

    const afterLightSession = await requireApiSession(new Headers({ cookie: cookieHeader }), auth);
    expect(afterLightSession.user.themePreference).toBe('light');
  });
});
