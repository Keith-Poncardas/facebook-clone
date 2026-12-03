import { type Database, eq, getDb, users } from '@repo/db';
import {
  AppError,
  type ThemePreference,
  themePreferenceSchema,
} from '@repo/shared';
import { getRedisClient, type Logger } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import { type BetterAuthRedisClientLike } from './auth-storage';
import { assertSameOrigin } from './csrf';
import { syncUserFieldsInSessionCache } from './session-cache';
import { serializeThemeCookie } from './theme';

export const updateThemeBodySchema = z.object({
  themePreference: themePreferenceSchema,
});

export interface ThemeRouteHandlerDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (requestHeaders: Headers) => Promise<ActiveSession>;
  updateUserTheme?: (userId: string, themePreference: ThemePreference) => Promise<void>;
  syncSessionCache?: (userId: string, themePreference: ThemePreference) => Promise<void>;
}

/**
 * Updates cached Better Auth session payloads in Redis (`ba:session:<token>`) so
 * immediate subsequent `getServerSession()` and `GET /api/me` reads reflect the new
 * `themePreference` without logging the user out. Best-effort on transient Redis errors.
 */
export async function syncUserThemeInSessionCache(
  db: Database,
  redis: BetterAuthRedisClientLike,
  userId: string,
  themePreference: ThemePreference,
  options: { keyPrefix?: string; logger?: Logger } = {},
): Promise<void> {
  await syncUserFieldsInSessionCache(db, redis, userId, { themePreference }, options);
}

async function defaultUpdateUserTheme(
  userId: string,
  themePreference: ThemePreference,
): Promise<void> {
  const db = getDb();
  await db
    .update(users)
    .set({
      themePreference,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

async function defaultSyncSessionCache(
  userId: string,
  themePreference: ThemePreference,
): Promise<void> {
  const db = getDb();
  const redis = getRedisClient();
  await syncUserThemeInSessionCache(db, redis, userId, themePreference);
}

function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function createThemeRouteHandler(deps: ThemeRouteHandlerDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const persistTheme = deps.updateUserTheme ?? defaultUpdateUserTheme;
  const syncCache = deps.syncSessionCache ?? defaultSyncSessionCache;

  return async function PATCH(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);

      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        throw AppError.badRequest('Request body must be valid JSON.');
      }

      const parsed = updateThemeBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid theme preference.',
        );
      }

      const { themePreference } = parsed.data;
      await persistTheme(active.user.id, themePreference);
      await syncCache(active.user.id, themePreference);

      const response = NextResponse.json(
        { themePreference },
        {
          status: 200,
          headers: {
            'Cache-Control': 'no-store',
          },
        },
      );

      response.headers.append(
        'Set-Cookie',
        serializeThemeCookie(themePreference, isHttpsRequest(request)),
      );

      return response;
    } catch (error) {
      return handleApiError(error, { route: '/api/me/theme', method: 'PATCH' });
    }
  };
}
