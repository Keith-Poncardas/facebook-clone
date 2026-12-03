import { type Database, eq, sessions } from '@repo/db';
import { REDIS_KEYS, type ThemePreference } from '@repo/shared';
import { createLogger, type Logger } from '@repo/shared/server';
import { type BetterAuthRedisClientLike } from './auth-storage';

export interface SessionUserCachePatch {
  name?: string;
  username?: string;
  bio?: string | null;
  image?: string | null;
  themePreference?: ThemePreference;
}

export interface SessionCacheOptions {
  keyPrefix?: string;
  logger?: Logger;
}

/**
 * Updates cached Better Auth session payloads in Redis (`ba:session:<token>`) in place
 * while preserving each session's remaining TTL, so immediate `getServerSession()` and
 * `GET /api/me` reads reflect updated user metadata without logging the user out.
 */
export async function syncUserFieldsInSessionCache(
  db: Pick<Database, 'select'>,
  redis: BetterAuthRedisClientLike,
  userId: string,
  patch: SessionUserCachePatch,
  options: SessionCacheOptions = {},
): Promise<void> {
  const logger = options.logger ?? createLogger('session-cache');
  const prefix = options.keyPrefix ?? '';

  try {
    const activeSessions = await db
      .select({ token: sessions.token, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.userId, userId));

    const nowMs = Date.now();
    await Promise.all(
      activeSessions.map(async ({ token, expiresAt }) => {
        const ttlSeconds = Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000);
        if (ttlSeconds <= 0) {
          return;
        }

        const key = `${prefix}${REDIS_KEYS.betterAuthSession(token)}`;
        const cachedRaw = await redis.get(key);
        if (!cachedRaw) {
          return;
        }

        try {
          const parsed = JSON.parse(cachedRaw) as {
            session?: Record<string, unknown>;
            user?: Record<string, unknown>;
          };
          if (!parsed || typeof parsed !== 'object' || !parsed.user) {
            return;
          }

          const updatedPayload = JSON.stringify({
            ...parsed,
            user: {
              ...parsed.user,
              ...patch,
              updatedAt: new Date().toISOString(),
            },
          });

          await redis.set(key, updatedPayload, 'EX', ttlSeconds);
        } catch (parseError) {
          logger.warn('Failed to parse cached Better Auth session payload during sync', {
            error: parseError,
          });
        }
      }),
    );
  } catch (error) {
    logger.warn('Failed to sync updated user fields to Redis session cache', { error });
  }
}

/**
 * Best-effort purge of Better Auth session keys (`ba:session:<token>` and optionally
 * `ba:session:active-sessions-<userId>`) from Redis on password revocation or account deletion.
 */
export async function purgeUserSessionCache(
  redis: Pick<BetterAuthRedisClientLike, 'del'>,
  userId: string,
  tokens: readonly string[],
  options: SessionCacheOptions & { includeActiveList?: boolean } = {},
): Promise<void> {
  const logger = options.logger ?? createLogger('session-cache');
  const prefix = options.keyPrefix ?? '';

  const keysToDelete = tokens
    .filter((token) => token.length > 0)
    .map((token) => `${prefix}${REDIS_KEYS.betterAuthSession(token)}`);

  if (options.includeActiveList !== false) {
    keysToDelete.push(`${prefix}${REDIS_KEYS.betterAuthSession(`active-sessions-${userId}`)}`);
  }

  if (keysToDelete.length === 0) {
    return;
  }

  try {
    await Promise.all(keysToDelete.map((key) => redis.del(key)));
  } catch (error) {
    logger.warn('Failed to purge Redis Better Auth session cache keys', { error });
  }
}

/**
 * Best-effort invalidation of cached public profile headers (`cache:profile:<username>`).
 */
export async function invalidateProfileCache(
  redis: Pick<BetterAuthRedisClientLike, 'del'>,
  usernames: readonly string[],
  options: SessionCacheOptions = {},
): Promise<void> {
  const logger = options.logger ?? createLogger('profile-cache');
  const prefix = options.keyPrefix ?? '';

  const uniqueUsernames = Array.from(
    new Set(usernames.map((u) => u.trim().toLowerCase()).filter(Boolean)),
  );
  if (uniqueUsernames.length === 0) {
    return;
  }

  try {
    await Promise.all(
      uniqueUsernames.map((username) => redis.del(`${prefix}${REDIS_KEYS.profileCache(username)}`)),
    );
  } catch (error) {
    logger.warn('Failed to invalidate Redis public profile cache', { error });
  }
}
