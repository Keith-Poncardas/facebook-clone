import { Redis, type RedisOptions } from 'ioredis';
import { REALTIME_CHANNEL_SCHEMAS, type RealtimeEventPayloadMap } from '../realtime.js';
import type { RedisChannel } from '../redis-keys.js';
import { createLogger, type Logger } from './logger.js';
import { getRedisEnv, isTlsRedisUrl, redactRedisUrl } from './redis-env.js';

export interface CreateRedisClientOptions {
  url?: string;
  lazyConnect?: boolean;
  maxRetriesPerRequest?: number | null;
  keyPrefix?: string;
  tls?: RedisOptions['tls'];
  logger?: Logger;
  connectionName?: string;
}

export interface RedisPublisherLike {
  publish(channel: string, message: string): Promise<number>;
}

export interface RedisSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  off(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

const DEFAULT_MAX_RETRY_DELAY_MS = 3_000;

interface RedisGlobalCache {
  __repoRedisSingleton?: Redis;
  __repoManagedRedisClients?: Set<Redis>;
}

const globalRedisCache = globalThis as typeof globalThis & RedisGlobalCache;

function getManagedClients(): Set<Redis> {
  if (!globalRedisCache.__repoManagedRedisClients) {
    globalRedisCache.__repoManagedRedisClients = new Set<Redis>();
  }
  return globalRedisCache.__repoManagedRedisClients;
}

/**
 * Pure options builder enabling unit tests to verify TLS activation for rediss://
 * and bounded reconnect backoff without opening network sockets.
 */
export function buildRedisOptions(
  url: string,
  options: Omit<CreateRedisClientOptions, 'url' | 'logger'> = {},
): RedisOptions {
  const redisOptions: RedisOptions = {
    enableReadyCheck: true,
    lazyConnect: options.lazyConnect ?? false,
    maxRetriesPerRequest:
      options.maxRetriesPerRequest !== undefined ? options.maxRetriesPerRequest : 3,
    retryStrategy: (times: number) => Math.min(times * 100, DEFAULT_MAX_RETRY_DELAY_MS),
  };

  if (options.keyPrefix) {
    redisOptions.keyPrefix = options.keyPrefix;
  }

  if (options.connectionName) {
    redisOptions.connectionName = options.connectionName;
  }

  if (isTlsRedisUrl(url)) {
    redisOptions.tls = options.tls ?? { rejectUnauthorized: true };
  } else if (options.tls) {
    redisOptions.tls = options.tls;
  }

  return redisOptions;
}

export function createRedisClient(options: CreateRedisClientOptions = {}): Redis {
  const url = options.url ?? getRedisEnv().REDIS_URL;
  const logger = options.logger ?? createLogger('redis');
  const client = new Redis(url, buildRedisOptions(url, options));

  client.on('error', (error: Error) => {
    logger.error('Redis client error', {
      endpoint: redactRedisUrl(url),
      error,
    });
  });

  getManagedClients().add(client);
  return client;
}

/**
 * Returns an HMR-safe singleton Redis client for standard commands (caching,
 * rate limiting, and Pub/Sub publishing). Do NOT put this client into SUBSCRIBE mode;
 * use `createRedisSubscriber()` for Pub/Sub subscriptions.
 */
export function getRedisClient(options: CreateRedisClientOptions = {}): Redis {
  if (!globalRedisCache.__repoRedisSingleton) {
    globalRedisCache.__repoRedisSingleton = createRedisClient(options);
  }
  return globalRedisCache.__repoRedisSingleton;
}

/**
 * Creates a dedicated Redis connection configured for Pub/Sub subscriptions
 * (`maxRetriesPerRequest: null` so long-lived subscriber connections survive reconnects).
 */
export function createRedisSubscriber(options: CreateRedisClientOptions = {}): Redis {
  return createRedisClient({
    ...options,
    maxRetriesPerRequest: null,
    connectionName: options.connectionName ?? 'realtime-subscriber',
  });
}

export async function pingRedis(client: Pick<Redis, 'ping'> = getRedisClient()): Promise<boolean> {
  const reply = await client.ping();
  return reply === 'PONG';
}

export async function closeRedisClients(): Promise<void> {
  const clients = Array.from(getManagedClients());
  getManagedClients().clear();
  globalRedisCache.__repoRedisSingleton = undefined;

  await Promise.all(
    clients.map(async (client) => {
      try {
        if (client.status === 'end') {
          return;
        }
        await client.quit();
      } catch {
        client.disconnect();
      }
    }),
  );
}

/**
 * Validates a typed realtime event payload with Zod before publishing it to Redis Pub/Sub.
 */
export async function publishRealtimeEvent<C extends RedisChannel>(
  client: RedisPublisherLike,
  channel: C,
  payload: RealtimeEventPayloadMap[C],
): Promise<number> {
  const schema = REALTIME_CHANNEL_SCHEMAS[channel];
  const validated = schema.parse(payload);
  return client.publish(channel, JSON.stringify(validated));
}

/**
 * Subscribes to a canonical Redis Pub/Sub channel and validates every incoming
 * JSON message against the channel's Zod schema before invoking `handler`.
 * Malformed messages are logged and safely dropped instead of throwing.
 */
export async function subscribeRealtimeEvent<C extends RedisChannel>(
  subscriber: RedisSubscriberLike,
  channel: C,
  handler: (payload: RealtimeEventPayloadMap[C]) => void | Promise<void>,
  logger: Logger = createLogger('redis-pubsub'),
): Promise<() => Promise<void>> {
  const schema = REALTIME_CHANNEL_SCHEMAS[channel];

  const onMessage = (incomingChannel: string, rawMessage: string) => {
    if (incomingChannel !== channel) {
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawMessage);
    } catch (error) {
      logger.warn('Dropped malformed JSON message on realtime channel', {
        channel,
        error,
      });
      return;
    }

    const validation = schema.safeParse(parsedJson);
    if (!validation.success) {
      logger.warn('Dropped schema-invalid payload on realtime channel', {
        channel,
        issueCount: validation.error.issues.length,
      });
      return;
    }

    void Promise.resolve(handler(validation.data as RealtimeEventPayloadMap[C])).catch((error) => {
      logger.error('Unhandled error in realtime channel handler', {
        channel,
        error,
      });
    });
  };

  subscriber.on('message', onMessage);
  await subscriber.subscribe(channel);

  return async () => {
    subscriber.off('message', onMessage);
    await subscriber.unsubscribe(channel);
  };
}
