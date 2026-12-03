import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { REDIS_CHANNELS } from '../redis-keys.js';
import { createLogger } from '../server/logger.js';
import {
  buildRedisOptions,
  publishRealtimeEvent,
  subscribeRealtimeEvent,
  type RedisSubscriberLike,
} from '../server/redis-client.js';
import { isTlsRedisUrl, parseRedisEnv, redactRedisUrl } from '../server/redis-env.js';

const UUID_1 = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const UUID_2 = '01937f5e-8a2b-7c3d-9e4f-1234567890a2';

class FakeSubscriber extends EventEmitter implements RedisSubscriberLike {
  subscribedChannels: string[] = [];

  async subscribe(channel: string): Promise<number> {
    this.subscribedChannels.push(channel);
    return this.subscribedChannels.length;
  }

  async unsubscribe(channel: string): Promise<number> {
    this.subscribedChannels = this.subscribedChannels.filter((c) => c !== channel);
    return this.subscribedChannels.length;
  }
}

describe('@repo/shared/server Redis env, TLS config & typed Pub/Sub', () => {
  it('validates REDIS_URL for local redis:// and TLS rediss:// without leaking credentials', () => {
    expect(parseRedisEnv({ REDIS_URL: 'redis://localhost:6379' }).REDIS_URL).toBe(
      'redis://localhost:6379',
    );
    expect(
      parseRedisEnv({ REDIS_URL: 'rediss://default:supersecret@upstash.io:6379' }).REDIS_URL,
    ).toBe('rediss://default:supersecret@upstash.io:6379');

    let caughtError: unknown;
    try {
      parseRedisEnv({ REDIS_URL: 'https://user:my_secret_pw@example.com' });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toContain('REDIS_URL');
    expect((caughtError as Error).message).not.toContain('my_secret_pw');
  });

  it('detects TLS URLs, redacts URLs, and builds TLS options automatically for rediss://', () => {
    expect(isTlsRedisUrl('redis://localhost:6379')).toBe(false);
    expect(isTlsRedisUrl('rediss://default:pw@prod.redis.io:6379')).toBe(true);
    expect(redactRedisUrl('rediss://default:pw@prod.redis.io:6379')).toBe(
      'rediss://***@prod.redis.io:6379',
    );

    const localOpts = buildRedisOptions('redis://localhost:6379');
    expect(localOpts.tls).toBeUndefined();
    expect(localOpts.maxRetriesPerRequest).toBe(3);
    expect(localOpts.retryStrategy?.(1)).toBe(100);
    expect(localOpts.retryStrategy?.(100)).toBe(3_000);

    const tlsOpts = buildRedisOptions('rediss://default:pw@prod.redis.io:6379');
    expect(tlsOpts.tls).toEqual({ rejectUnauthorized: true });
  });

  it('validates payloads on publish and safely drops invalid payloads on subscribe', async () => {
    const published: Array<{ channel: string; message: string }> = [];
    const fakePublisher = {
      async publish(channel: string, message: string) {
        published.push({ channel, message });
        return 1;
      },
    };

    await publishRealtimeEvent(fakePublisher, REDIS_CHANNELS.CONTROL_EVICT, {
      userId: UUID_1,
      conversationId: UUID_2,
      reason: 'removed',
    });

    expect(published).toHaveLength(1);
    expect(published[0]?.channel).toBe(REDIS_CHANNELS.CONTROL_EVICT);

    // Invalid payload is rejected before publish is called
    let invalidPublishError: unknown;
    try {
      await publishRealtimeEvent(fakePublisher, REDIS_CHANNELS.CONTROL_EVICT, {
        userId: 'not-a-uuid',
        conversationId: UUID_2,
        reason: 'removed',
      });
    } catch (error) {
      invalidPublishError = error;
    }
    expect(invalidPublishError).toBeInstanceOf(Error);
    expect(published).toHaveLength(1);

    // Subscriber delivers valid events and drops malformed JSON / schema-invalid payloads
    const warnings: string[] = [];
    const logger = createLogger('test-pubsub', {
      minLevel: 'warn',
      write: (line) => warnings.push(line),
    });
    const subscriber = new FakeSubscriber();
    const handler = vi.fn();

    const unsubscribe = await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.CONTROL_EVICT,
      handler,
      logger,
    );

    subscriber.emit('message', REDIS_CHANNELS.CONTROL_EVICT, '{not-json');
    subscriber.emit(
      'message',
      REDIS_CHANNELS.CONTROL_EVICT,
      JSON.stringify({ userId: 'bad', conversationId: UUID_2, reason: 'removed' }),
    );
    subscriber.emit(
      'message',
      REDIS_CHANNELS.CONTROL_EVICT,
      JSON.stringify({ userId: UUID_1, conversationId: UUID_2, reason: 'left' }),
    );

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({
      userId: UUID_1,
      conversationId: UUID_2,
      reason: 'left',
    });
    expect(warnings).toHaveLength(2);

    await unsubscribe();
    expect(subscriber.subscribedChannels).toHaveLength(0);
  });
});
