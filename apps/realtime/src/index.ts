import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb } from '@repo/db';
import { APP_NAME } from '@repo/shared';
import {
  closeRedisClients,
  createLogger,
  createRedisClient,
  createRedisSubscriber,
} from '@repo/shared/server';
import dotenv from 'dotenv';
import { getRealtimeEnv } from './env.js';
import { createDbMembershipVerifier } from './membership.js';
import { createRealtimeServer } from './server.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// Load local and monorepo root .env files without overriding already-set container/CI variables
dotenv.config({ path: path.resolve(currentDir, '../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });

const logger = createLogger('realtime');

async function main(): Promise<void> {
  const env = getRealtimeEnv();
  const dbHandle = createDb({ connectionUrl: env.DATABASE_URL });
  const presenceRedis = createRedisClient({
    url: env.REDIS_URL,
    connectionName: 'realtime-presence',
    logger,
  });
  const subscriber = createRedisSubscriber({
    url: env.REDIS_URL,
    connectionName: 'realtime-pubsub',
    logger,
  });

  const server = createRealtimeServer({
    allowedOrigins: env.REALTIME_CORS_ORIGINS,
    tokenSecret: env.REALTIME_TOKEN_SECRET,
    subscriber,
    presenceRedis,
    verifyConversationMembership: createDbMembershipVerifier(dbHandle.db),
    logger,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('Received shutdown signal, closing realtime service', { signal });
    try {
      await server.close();
      await Promise.allSettled([closeRedisClients(), dbHandle.close()]);
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  const { port } = await server.start(env.REALTIME_PORT);
  logger.info(`[${APP_NAME}] Realtime Socket.IO server listening`, {
    port,
    allowedOrigins: env.REALTIME_CORS_ORIGINS,
  });
}

void main().catch((error) => {
  logger.error('Fatal error starting realtime service', { error });
  process.exit(1);
});
