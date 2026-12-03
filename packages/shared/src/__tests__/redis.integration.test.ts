import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RealtimeEvictEvent } from '../realtime.js';
import { REDIS_CHANNELS } from '../redis-keys.js';
import { checkRateLimit } from '../server/rate-limiter.js';
import {
  closeRedisClients,
  createRedisClient,
  createRedisSubscriber,
  pingRedis,
  publishRealtimeEvent,
  subscribeRealtimeEvent,
} from '../server/redis-client.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_REDIS_URL) {
  throw new Error(
    'TEST_REDIS_URL must be set to run live Redis integration tests (e.g. redis://localhost:6379/15).',
  );
}

const runPrefix = `p1s3_test:${randomUUID()}:`;

describe('Live Redis integration tests (TEST_REDIS_URL)', () => {
  const client = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
  const subscriber = createRedisSubscriber({ url: TEST_REDIS_URL, lazyConnect: true });

  beforeAll(async () => {
    await client.connect();
    await subscriber.connect();
  });

  afterAll(async () => {
    try {
      const keys = await client.keys(`${runPrefix}*`);
      if (keys.length > 0) {
        await client.del(...keys);
      }
    } finally {
      await closeRedisClients();
    }
  });

  it('responds to PING against the configured Redis server', async () => {
    expect(await pingRedis(client)).toBe(true);
  });

  it('enforces atomic Lua sliding-window rate limits and expires cleanly', async () => {
    const policy = {
      scope: 'integration-test',
      limit: 2,
      windowSeconds: 2,
      failureMode: 'closed' as const,
    };

    const r1 = await checkRateLimit(client, policy, 'user-1', { keyPrefix: runPrefix });
    const r2 = await checkRateLimit(client, policy, 'user-1', { keyPrefix: runPrefix });
    const r3 = await checkRateLimit(client, policy, 'user-1', { keyPrefix: runPrefix });

    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    await new Promise((resolve) => setTimeout(resolve, 2_100));

    const r4 = await checkRateLimit(client, policy, 'user-1', { keyPrefix: runPrefix });
    expect(r4.allowed).toBe(true);
  });

  it('delivers typed realtime Pub/Sub events between publisher and subscriber', async () => {
    const expectedPayload: RealtimeEvictEvent = {
      userId: '01937f5e-8a2b-7c3d-9e4f-1234567890a1',
      conversationId: '01937f5e-8a2b-7c3d-9e4f-1234567890a2',
      reason: 'removed',
    };

    const received = new Promise<RealtimeEvictEvent>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for Pub/Sub event')), 5_000);
      void subscribeRealtimeEvent(subscriber, REDIS_CHANNELS.CONTROL_EVICT, (payload) => {
        if (
          payload.userId === expectedPayload.userId &&
          payload.conversationId === expectedPayload.conversationId
        ) {
          clearTimeout(timeout);
          resolve(payload);
        }
      });
    });

    // Brief pause so SUBSCRIBE registration completes before publish
    await new Promise((resolve) => setTimeout(resolve, 100));
    await publishRealtimeEvent(client, REDIS_CHANNELS.CONTROL_EVICT, expectedPayload);

    await expect(received).resolves.toEqual(expectedPayload);
  });
});
