import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  conversationParticipants,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  inArray,
  users,
} from '@repo/db';
import {
  type ConversationRoomAck,
  type PresenceQueryAck,
  REDIS_CHANNELS,
  REDIS_KEYS,
  type RealtimeDisconnectedEvent,
  type RealtimeEvictEvent,
  type RealtimeMessagePayload,
  type RealtimeNotificationEvent,
  SOCKET_EVENTS,
  type TypingIndicatorEvent,
} from '@repo/shared';
import {
  closeRedisClients,
  createRedisClient,
  createRedisSubscriber,
  publishRealtimeEvent,
  signRealtimeToken,
} from '@repo/shared/server';
import dotenv from 'dotenv';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbMembershipVerifier } from '../membership.js';
import { createRealtimeServer, type RealtimeServerHandle } from '../server.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;

function assertSafeTestDatabaseUrl(url: string): void {
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run realtime integration tests against non-test database "${dbName}". Set TEST_DATABASE_URL ending in "_test".`,
    );
  }
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 5_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);

    const onEvent = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };

    socket.once(event, onEvent);
  });
}

async function connectSocket(port: number, token: string): Promise<ClientSocket> {
  const client = createClient(`http://127.0.0.1:${port}`, {
    transports: ['websocket'],
    reconnection: false,
    auth: { token },
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out connecting Socket.IO client')), 5_000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return client;
}

describe('realtime service live Redis Pub/Sub + PostgreSQL integration', () => {
  if (!TEST_DATABASE_URL || !TEST_REDIS_URL) {
    throw new Error(
      'TEST_DATABASE_URL and TEST_REDIS_URL (or REDIS_URL) are required for realtime integration tests.',
    );
  }

  assertSafeTestDatabaseUrl(TEST_DATABASE_URL);

  const secret = 'integration-test-realtime-hmac-secret-at-least-32-chars!';
  const prefix = `rtint:${generateUuidV7().slice(0, 8)}:`;
  const aliceId = generateUuidV7();
  const bobId = generateUuidV7();
  const outsiderId = generateUuidV7();
  const sessionId = generateUuidV7();
  const convId = generateUuidV7();

  const dbHandle = createDb({ connectionUrl: TEST_DATABASE_URL });
  const publisher = createRedisClient({ url: TEST_REDIS_URL, connectionName: 'rt-int-pub' });
  const presenceRedis = createRedisClient({ url: TEST_REDIS_URL, connectionName: 'rt-int-pres' });
  const subscriber = createRedisSubscriber({ url: TEST_REDIS_URL, connectionName: 'rt-int-sub' });

  let server: RealtimeServerHandle;
  let port = 0;
  const openClients: ClientSocket[] = [];

  beforeAll(async () => {
    const suffix = generateUuidV7().replace(/-/g, '').slice(0, 8);
    await dbHandle.db.insert(users).values([
      {
        id: aliceId,
        name: 'Alice RT',
        email: `alice_rt_${suffix}@example.com`,
        username: `alice_rt_${suffix}`,
      },
      {
        id: bobId,
        name: 'Bob RT',
        email: `bob_rt_${suffix}@example.com`,
        username: `bob_rt_${suffix}`,
      },
      {
        id: outsiderId,
        name: 'Charlie RT',
        email: `charlie_rt_${suffix}@example.com`,
        username: `charlie_rt_${suffix}`,
      },
    ]);

    await dbHandle.db.insert(conversations).values({
      id: convId,
      type: 'GROUP',
      name: 'Realtime Integration Room',
      createdById: aliceId,
    });

    await dbHandle.db.insert(conversationParticipants).values([
      { conversationId: convId, userId: aliceId, role: 'ADMIN' },
      { conversationId: convId, userId: bobId, role: 'MEMBER' },
    ]);

    server = createRealtimeServer({
      allowedOrigins: ['http://localhost:3000'],
      tokenSecret: secret,
      subscriber,
      presenceRedis,
      presenceKeyPrefix: prefix,
      verifyConversationMembership: createDbMembershipVerifier(dbHandle.db),
    });

    const started = await server.start(0, '127.0.0.1');
    port = started.port;
  });

  afterAll(async () => {
    for (const client of openClients.splice(0)) {
      client.disconnect();
    }
    if (server) {
      await server.close();
    }
    await presenceRedis
      .del(
        `${prefix}${REDIS_KEYS.presenceUser(aliceId)}`,
        `${prefix}${REDIS_KEYS.presenceUser(bobId)}`,
        `${prefix}${REDIS_KEYS.presenceUser(outsiderId)}`,
      )
      .catch(() => undefined);

    await dbHandle.db
      .delete(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, convId));
    await dbHandle.db.delete(conversations).where(eq(conversations.id, convId));
    await dbHandle.db.delete(users).where(inArray(users.id, [aliceId, bobId, outsiderId]));

    await closeRedisClients();
    await dbHandle.close();
  });

  it('enforces PostgreSQL membership, bridges real Redis Pub/Sub events/controls, and stores Redis presence TTL', async () => {
    const alice = await connectSocket(
      port,
      signRealtimeToken({ userId: aliceId, sessionId }, secret).token,
    );
    const bob = await connectSocket(
      port,
      signRealtimeToken({ userId: bobId, sessionId }, secret).token,
    );
    const outsider = await connectSocket(
      port,
      signRealtimeToken({ userId: outsiderId, sessionId }, secret).token,
    );
    openClients.push(alice, bob, outsider);

    // 1. Real PostgreSQL conversation_participants verification
    const aliceJoin = await new Promise<ConversationRoomAck>((resolve) => {
      alice.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: convId }, resolve);
    });
    const bobJoin = await new Promise<ConversationRoomAck>((resolve) => {
      bob.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: convId }, resolve);
    });
    const outsiderJoin = await new Promise<ConversationRoomAck>((resolve) => {
      outsider.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: convId }, resolve);
    });

    expect(aliceJoin).toEqual({ ok: true, conversationId: convId });
    expect(bobJoin).toEqual({ ok: true, conversationId: convId });
    expect(outsiderJoin).toMatchObject({ ok: false, code: 'FORBIDDEN' });

    // 2. Real Redis presence heartbeat + key TTL (<= 60s, > 0s) and presence:query
    await new Promise<void>((resolve) => {
      alice.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {}, () => resolve());
    });
    await new Promise<void>((resolve) => {
      bob.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {}, () => resolve());
    });

    const alicePresenceKey = `${prefix}${REDIS_KEYS.presenceUser(aliceId)}`;
    const ttl = await presenceRedis.ttl(alicePresenceKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    const queryAck = await new Promise<PresenceQueryAck>((resolve) => {
      alice.emit(SOCKET_EVENTS.PRESENCE_QUERY, { userIds: [aliceId, bobId] }, resolve);
    });
    expect(queryAck).toEqual({
      ok: true,
      statuses: {
        [aliceId]: 'online',
        [bobId]: 'online',
      },
    });

    // 3. Real Redis Pub/Sub rt:events:message & typing propagation
    const bobMsgPromise = waitForEvent<RealtimeMessagePayload>(bob, SOCKET_EVENTS.MESSAGE_NEW);
    const typingPromise = waitForEvent<TypingIndicatorEvent>(bob, SOCKET_EVENTS.TYPING_UPDATE);

    alice.emit(SOCKET_EVENTS.TYPING_START, { conversationId: convId });
    await expect(typingPromise).resolves.toEqual({
      conversationId: convId,
      userId: aliceId,
      isTyping: true,
    });

    await publishRealtimeEvent(publisher, REDIS_CHANNELS.MESSAGE, {
      conversationId: convId,
      recipientUserIds: [aliceId, bobId],
      message: {
        id: generateUuidV7(),
        conversationId: convId,
        senderId: aliceId,
        senderName: 'Alice RT',
        senderUsername: 'alice_rt',
        senderImage: null,
        body: 'Live Redis Pub/Sub hello!',
        createdAt: new Date().toISOString(),
      },
    });
    await expect(bobMsgPromise).resolves.toMatchObject({ body: 'Live Redis Pub/Sub hello!' });

    // 4. Real Redis Pub/Sub rt:events:notification
    const bobNotifPromise = waitForEvent<RealtimeNotificationEvent>(
      bob,
      SOCKET_EVENTS.NOTIFICATION_NEW,
    );
    await publishRealtimeEvent(publisher, REDIS_CHANNELS.NOTIFICATION, {
      recipientId: bobId,
      unreadCount: 1,
      notification: {
        id: generateUuidV7(),
        recipientId: bobId,
        actorId: aliceId,
        type: 'FRIEND_REQUEST',
        postId: null,
        commentId: null,
        isRead: false,
        createdAt: new Date().toISOString(),
      },
    });
    await expect(bobNotifPromise).resolves.toMatchObject({ recipientId: bobId, unreadCount: 1 });

    // 5. Real Redis Pub/Sub rt:control:evict
    const bobEvictPromise = waitForEvent<RealtimeEvictEvent>(
      bob,
      SOCKET_EVENTS.CONVERSATION_EVICTED,
    );
    await publishRealtimeEvent(publisher, REDIS_CHANNELS.CONTROL_EVICT, {
      userId: bobId,
      conversationId: convId,
      reason: 'removed',
    });
    await expect(bobEvictPromise).resolves.toEqual({
      userId: bobId,
      conversationId: convId,
      reason: 'removed',
    });

    // 6. Real Redis Pub/Sub rt:control:disconnect
    const aliceDisconnectNotice = waitForEvent<RealtimeDisconnectedEvent>(
      alice,
      SOCKET_EVENTS.REALTIME_DISCONNECTED,
    );
    const aliceDisconnectEvent = waitForEvent<string>(alice, 'disconnect');
    await publishRealtimeEvent(publisher, REDIS_CHANNELS.CONTROL_DISCONNECT, {
      userId: aliceId,
      reason: 'account_deleted',
    });
    await expect(aliceDisconnectNotice).resolves.toEqual({ reason: 'account_deleted' });
    await aliceDisconnectEvent;
    expect(alice.connected).toBe(false);
  });
});
