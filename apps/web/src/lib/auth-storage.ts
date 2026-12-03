import { REDIS_KEYS } from '@repo/shared';
import { createLogger, type Logger } from '@repo/shared/server';

export interface BetterAuthRedisClientLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, secondsToken: 'EX', seconds: number): Promise<unknown>;
  del(key: string): Promise<number>;
  incr?(key: string): Promise<number>;
  expire?(key: string, seconds: number): Promise<number>;
}

export interface BetterAuthSecondaryStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
  getAndDelete(key: string): Promise<string | null>;
  increment(key: string, ttl?: number): Promise<number>;
}

export interface CreateBetterAuthRedisStorageOptions {
  keyPrefix?: string;
  logger?: Logger;
}

/**
 * Better Auth SecondaryStorage implementation backed by Redis (`ba:session:<key>`).
 * PostgreSQL remains authoritative (`storeSessionInDatabase: true`), while Redis
 * accelerates session lookups and immediately purges keys on logout/revocation.
 */
export function createBetterAuthRedisStorage(
  redis: BetterAuthRedisClientLike,
  options: CreateBetterAuthRedisStorageOptions = {},
): BetterAuthSecondaryStorage {
  const logger = options.logger ?? createLogger('auth-cache');
  const prefix = options.keyPrefix ?? '';

  function formatKey(key: string): string {
    return `${prefix}${REDIS_KEYS.betterAuthSession(key)}`;
  }

  return {
    async get(key: string): Promise<string | null> {
      try {
        return await redis.get(formatKey(key));
      } catch (error) {
        logger.warn('Redis session cache get failed; falling back to PostgreSQL', { error });
        return null;
      }
    },

    async set(key: string, value: string, ttl?: number): Promise<void> {
      try {
        const fullKey = formatKey(key);
        if (typeof ttl === 'number' && ttl > 0) {
          await redis.set(fullKey, value, 'EX', Math.ceil(ttl));
        } else {
          await redis.set(fullKey, value);
        }
      } catch (error) {
        logger.warn('Redis session cache set failed', { error });
      }
    },

    async delete(key: string): Promise<void> {
      try {
        await redis.del(formatKey(key));
      } catch (error) {
        logger.warn('Redis session cache delete failed', { error });
      }
    },

    async getAndDelete(key: string): Promise<string | null> {
      try {
        const fullKey = formatKey(key);
        const value = await redis.get(fullKey);
        if (value !== null) {
          await redis.del(fullKey);
        }
        return value;
      } catch (error) {
        logger.warn('Redis session cache getAndDelete failed', { error });
        return null;
      }
    },

    async increment(key: string, ttl?: number): Promise<number> {
      try {
        const fullKey = formatKey(key);
        if (redis.incr) {
          const next = await redis.incr(fullKey);
          if (typeof ttl === 'number' && ttl > 0 && next === 1 && redis.expire) {
            await redis.expire(fullKey, Math.ceil(ttl));
          }
          return next;
        }
        const current = Number((await redis.get(fullKey)) ?? '0');
        const next = Number.isFinite(current) ? current + 1 : 1;
        if (typeof ttl === 'number' && ttl > 0) {
          await redis.set(fullKey, String(next), 'EX', Math.ceil(ttl));
        } else {
          await redis.set(fullKey, String(next));
        }
        return next;
      } catch (error) {
        logger.warn('Redis session cache increment failed', { error });
        return 1;
      }
    },
  };
}
