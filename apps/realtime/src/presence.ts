import { type PresenceStatus, REDIS_KEYS, REDIS_TTLS } from '@repo/shared';

export interface PresenceRedisPipelineLike {
  sadd?(key: string, ...members: string[]): unknown;
  expire?(key: string, seconds: number): unknown;
  scard(key: string): unknown;
  exec(): Promise<Array<[Error | null, unknown]> | null>;
}

export interface PresenceRedisLike {
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  scard(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  del(key: string): Promise<number>;
  pipeline?(): PresenceRedisPipelineLike;
}

export interface PresenceStoreOptions {
  ttlSeconds?: number;
  keyPrefix?: string;
}

export interface PresenceConnectResult {
  becameOnline: boolean;
  activeCount: number;
}

export interface PresenceDisconnectResult {
  becameOffline: boolean;
  activeCount: number;
}

/**
 * Ephemeral Redis Set presence store (`presence:user:<userId>`, 60s TTL).
 * Handles multi-tab socket tracking without ever reading or writing PostgreSQL.
 */
export class PresenceStore {
  private readonly redis: PresenceRedisLike;
  private readonly ttlSeconds: number;
  private readonly keyPrefix: string;

  constructor(redis: PresenceRedisLike, options: PresenceStoreOptions = {}) {
    this.redis = redis;
    this.ttlSeconds = options.ttlSeconds ?? REDIS_TTLS.PRESENCE_SECONDS;
    this.keyPrefix = options.keyPrefix ?? '';
  }

  private buildKey(userId: string): string {
    return `${this.keyPrefix}${REDIS_KEYS.presenceUser(userId)}`;
  }

  async markConnected(userId: string, socketId: string): Promise<PresenceConnectResult> {
    const key = this.buildKey(userId);

    if (typeof this.redis.pipeline === 'function') {
      const pipeline = this.redis.pipeline();
      if (typeof pipeline.sadd === 'function' && typeof pipeline.expire === 'function') {
        pipeline.sadd(key, socketId);
        pipeline.expire(key, this.ttlSeconds);
        pipeline.scard(key);
        const results = await pipeline.exec();
        const scardEntry = results?.[2];
        if (scardEntry?.[0]) {
          throw scardEntry[0];
        }
        const activeCount = Number(scardEntry?.[1] ?? 1);
        return {
          becameOnline: activeCount === 1,
          activeCount,
        };
      }
    }

    await this.redis.sadd(key, socketId);
    await this.redis.expire(key, this.ttlSeconds);
    const activeCount = Number(await this.redis.scard(key));
    return {
      becameOnline: activeCount === 1,
      activeCount,
    };
  }

  async refreshHeartbeat(userId: string, socketId: string): Promise<{ ttlSeconds: number }> {
    const key = this.buildKey(userId);

    if (typeof this.redis.pipeline === 'function') {
      const pipeline = this.redis.pipeline();
      if (typeof pipeline.sadd === 'function' && typeof pipeline.expire === 'function') {
        pipeline.sadd(key, socketId);
        pipeline.expire(key, this.ttlSeconds);
        const results = await pipeline.exec();
        const firstErr = results?.find(([err]) => err !== null)?.[0];
        if (firstErr) {
          throw firstErr;
        }
        return { ttlSeconds: this.ttlSeconds };
      }
    }

    await this.redis.sadd(key, socketId);
    await this.redis.expire(key, this.ttlSeconds);
    return { ttlSeconds: this.ttlSeconds };
  }

  async markDisconnected(userId: string, socketId: string): Promise<PresenceDisconnectResult> {
    const key = this.buildKey(userId);
    await this.redis.srem(key, socketId);
    const activeCount = Number(await this.redis.scard(key));
    if (activeCount <= 0) {
      await this.redis.del(key);
      return { becameOffline: true, activeCount: 0 };
    }
    return { becameOffline: false, activeCount };
  }

  async queryStatuses(userIds: readonly string[]): Promise<Record<string, PresenceStatus>> {
    const uniqueIds = Array.from(new Set(userIds));
    const statuses: Record<string, PresenceStatus> = {};

    if (uniqueIds.length === 0) {
      return statuses;
    }

    if (typeof this.redis.pipeline === 'function') {
      const pipeline = this.redis.pipeline();
      for (const userId of uniqueIds) {
        pipeline.scard(this.buildKey(userId));
      }
      const results = await pipeline.exec();
      uniqueIds.forEach((userId, index) => {
        const entry = results?.[index];
        const count = entry && !entry[0] ? Number(entry[1] ?? 0) : 0;
        statuses[userId] = count > 0 ? 'online' : 'offline';
      });
      return statuses;
    }

    const counts = await Promise.all(
      uniqueIds.map(async (userId) => Number(await this.redis.scard(this.buildKey(userId)))),
    );
    uniqueIds.forEach((userId, index) => {
      statuses[userId] = (counts[index] ?? 0) > 0 ? 'online' : 'offline';
    });
    return statuses;
  }
}
