import {
  REDIS_CHANNELS,
  type RealtimeConversationReadEvent,
  type RealtimeDisconnectEvent,
  type RealtimeEvictEvent,
  type RealtimeMessageEvent,
  type RealtimeNotificationEvent,
  type RedisChannel,
  type RealtimeEventPayloadMap,
} from '@repo/shared';
import {
  createLogger,
  getRedisClient,
  type Logger,
  publishRealtimeEvent,
  type RedisPublisherLike,
} from '@repo/shared/server';

export interface RealtimePublisherOptions {
  redis?: RedisPublisherLike;
  logger?: Logger;
}

const defaultLogger = createLogger('web-realtime-publisher');

/**
 * Publishes a validated realtime event over Redis Pub/Sub best-effort so transient
 * Redis errors never fail already-committed PostgreSQL mutations in apps/web.
 */
export async function publishRealtimeEventBestEffort<C extends RedisChannel>(
  channel: C,
  payload: RealtimeEventPayloadMap[C],
  options: RealtimePublisherOptions = {},
): Promise<boolean> {
  const logger = options.logger ?? defaultLogger;
  try {
    const redis = options.redis ?? getRedisClient();
    await publishRealtimeEvent(redis, channel, payload);
    return true;
  } catch (error) {
    logger.warn('Failed to publish realtime event to Redis Pub/Sub', {
      channel,
      error,
    });
    return false;
  }
}

export function publishMessageEvent(
  payload: RealtimeMessageEvent,
  options?: RealtimePublisherOptions,
): Promise<boolean> {
  return publishRealtimeEventBestEffort(REDIS_CHANNELS.MESSAGE, payload, options);
}

export function publishReadEvent(
  payload: RealtimeConversationReadEvent,
  options?: RealtimePublisherOptions,
): Promise<boolean> {
  return publishRealtimeEventBestEffort(REDIS_CHANNELS.READ, payload, options);
}

export function publishNotificationEvent(
  payload: RealtimeNotificationEvent,
  options?: RealtimePublisherOptions,
): Promise<boolean> {
  return publishRealtimeEventBestEffort(REDIS_CHANNELS.NOTIFICATION, payload, options);
}

export function publishEvictEvent(
  payload: RealtimeEvictEvent,
  options?: RealtimePublisherOptions,
): Promise<boolean> {
  return publishRealtimeEventBestEffort(REDIS_CHANNELS.CONTROL_EVICT, payload, options);
}

export function publishDisconnectEvent(
  payload: RealtimeDisconnectEvent,
  options?: RealtimePublisherOptions,
): Promise<boolean> {
  return publishRealtimeEventBestEffort(REDIS_CHANNELS.CONTROL_DISCONNECT, payload, options);
}
