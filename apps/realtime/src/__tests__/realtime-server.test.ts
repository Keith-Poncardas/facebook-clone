import { EventEmitter } from 'node:events';
import {
  type ConversationRoomAck,
  type PresenceHeartbeatAck,
  type PresenceQueryAck,
  type PresenceStatusEvent,
  type PresenceSubscriptionAck,
  REDIS_CHANNELS,
  type RealtimeDisconnectedEvent,
  type RealtimeEvictEvent,
  type RealtimeMessagePayload,
  type RealtimeMessageUnreadEvent,
  type RealtimeNotificationEvent,
  SOCKET_EVENTS,
  type TypingIndicatorEvent,
} from '@repo/shared';
import {
  publishRealtimeEvent,
  type RedisPublisherLike,
  type RedisSubscriberLike,
  signRealtimeToken,
} from '@repo/shared/server';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PresenceRedisLike } from '../presence.js';
import { createRealtimeServer, type RealtimeServerHandle } from '../server.js';

const TOKEN_SECRET = 'realtime-unit-test-hmac-secret-at-least-32-chars!';
const OTHER_SECRET = 'wrong-secret-for-unit-tests-at-least-32-characters!';
const ALLOWED_ORIGIN = 'http://localhost:3000';

const ALICE_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const BOB_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a2';
const CHARLIE_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a3';
const SESSION_1 = '01937f5e-8a2b-7c3d-9e4f-1234567890b1';
const SESSION_2 = '01937f5e-8a2b-7c3d-9e4f-1234567890b2';
const CONV_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890c1';
const MSG_ID_1 = '01937f5e-8a2b-7c3d-9e4f-1234567890d1';
const MSG_ID_2 = '01937f5e-8a2b-7c3d-9e4f-1234567890d2';
const NOTIF_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890e1';
const POST_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890f1';

class InMemoryPubSub implements RedisPublisherLike, RedisSubscriberLike {
  private readonly emitter = new EventEmitter();
  private readonly subscribed = new Set<string>();

  async subscribe(channel: string): Promise<number> {
    this.subscribed.add(channel);
    return this.subscribed.size;
  }

  async unsubscribe(channel: string): Promise<number> {
    this.subscribed.delete(channel);
    return this.subscribed.size;
  }

  on(event: 'message', listener: (channel: string, message: string) => void): this {
    this.emitter.on(event, listener);
    return this;
  }

  off(event: 'message', listener: (channel: string, message: string) => void): this {
    this.emitter.off(event, listener);
    return this;
  }

  async publish(channel: string, message: string): Promise<number> {
    if (!this.subscribed.has(channel)) {
      return 0;
    }
    this.emitter.emit('message', channel, message);
    return 1;
  }
}

class InMemoryPresenceRedis implements PresenceRedisLike {
  readonly sets = new Map<string, Set<string>>();
  readonly ttls = new Map<string, number>();

  async sadd(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key) ?? new Set<string>();
    let added = 0;
    for (const member of members) {
      if (!set.has(member)) {
        set.add(member);
        added += 1;
      }
    }
    this.sets.set(key, set);
    return added;
  }

  async srem(key: string, ...members: string[]): Promise<number> {
    const set = this.sets.get(key);
    if (!set) {
      return 0;
    }
    let removed = 0;
    for (const member of members) {
      if (set.delete(member)) {
        removed += 1;
      }
    }
    return removed;
  }

  async scard(key: string): Promise<number> {
    return this.sets.get(key)?.size ?? 0;
  }

  async expire(key: string, seconds: number): Promise<number> {
    if (!this.sets.has(key)) {
      return 0;
    }
    this.ttls.set(key, seconds);
    return 1;
  }

  async del(key: string): Promise<number> {
    this.ttls.delete(key);
    return this.sets.delete(key) ? 1 : 0;
  }
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 3_000): Promise<T> {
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

function waitForConnectError(socket: ClientSocket, timeoutMs = 3_000): Promise<Error> {
  return new Promise<Error>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for connect_error'));
    }, timeoutMs);

    socket.once('connect', () => {
      clearTimeout(timer);
      reject(new Error('Expected connection rejection, but socket connected'));
    });

    socket.once('connect_error', (error: Error) => {
      clearTimeout(timer);
      resolve(error);
    });
  });
}

async function connectSocket(
  port: number,
  options: { token?: string; origin?: string; transports?: Array<'websocket' | 'polling'> } = {},
): Promise<ClientSocket> {
  const client = createClient(`http://127.0.0.1:${port}`, {
    transports: options.transports ?? ['websocket'],
    reconnection: false,
    auth: options.token !== undefined ? { token: options.token } : {},
    ...(options.origin ? { extraHeaders: { origin: options.origin } } : {}),
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out connecting socket')), 3_000);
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

describe('createRealtimeServer (Socket.IO auth, CORS, rooms, Pub/Sub, presence & typing)', () => {
  const servers: RealtimeServerHandle[] = [];
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.disconnect();
    }
    for (const server of servers.splice(0)) {
      await server.close();
    }
  });

  async function bootServer(
    options: {
      now?: () => number;
      verifyConversationMembership?: (userId: string, conversationId: string) => Promise<boolean>;
    } = {},
  ) {
    const pubsub = new InMemoryPubSub();
    const presenceRedis = new InMemoryPresenceRedis();
    const verifyMembership = vi.fn(
      options.verifyConversationMembership ??
        (async (userId: string, conversationId: string) =>
          conversationId === CONV_ID && (userId === ALICE_ID || userId === BOB_ID)),
    );

    const server = createRealtimeServer({
      allowedOrigins: [ALLOWED_ORIGIN],
      tokenSecret: TOKEN_SECRET,
      subscriber: pubsub,
      presenceRedis,
      verifyConversationMembership: verifyMembership,
      now: options.now,
    });
    servers.push(server);

    const { port } = await server.start(0, '127.0.0.1');
    return { server, port, pubsub, presenceRedis, verifyMembership };
  }

  it('serves GET /health with 200 OK while Socket.IO is attached and enforces strict CORS', async () => {
    const { port } = await bootServer();

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    await expect(healthRes.json()).resolves.toMatchObject({ status: 'ok', service: 'realtime' });

    const validToken = signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_1 }, TOKEN_SECRET)
      .token;

    // Allowed origin succeeds
    const allowedClient = await connectSocket(port, {
      token: validToken,
      origin: ALLOWED_ORIGIN,
      transports: ['polling', 'websocket'],
    });
    clients.push(allowedClient);
    expect(allowedClient.connected).toBe(true);

    // Disallowed origin is rejected
    const badOriginClient = createClient(`http://127.0.0.1:${port}`, {
      transports: ['polling'],
      reconnection: false,
      auth: { token: validToken },
      extraHeaders: { origin: 'https://evil.example.com' },
    });
    clients.push(badOriginClient);
    const corsError = await waitForConnectError(badOriginClient);
    expect(corsError).toBeInstanceOf(Error);
  });

  it('rejects connections with missing, malformed, wrong-secret, or expired tokens', async () => {
    const baseNow = Date.UTC(2026, 11, 2, 10, 0, 0);
    let currentNow = baseNow;
    const { port } = await bootServer({ now: () => currentNow });

    const expiredToken = signRealtimeToken(
      { userId: ALICE_ID, sessionId: SESSION_1 },
      TOKEN_SECRET,
      { nowMs: baseNow - 120_000 },
    ).token;
    const wrongSecretToken = signRealtimeToken(
      { userId: ALICE_ID, sessionId: SESSION_1 },
      OTHER_SECRET,
      { nowMs: baseNow },
    ).token;

    const badAuthCases: Array<{ label: string; token?: string }> = [
      { label: 'missing token', token: undefined },
      { label: 'malformed token', token: 'not-a-valid-token' },
      { label: 'wrong-secret token', token: wrongSecretToken },
      { label: 'expired token', token: expiredToken },
    ];

    for (const testCase of badAuthCases) {
      const client = createClient(`http://127.0.0.1:${port}`, {
        transports: ['websocket'],
        reconnection: false,
        auth: testCase.token !== undefined ? { token: testCase.token } : {},
      });
      clients.push(client);
      const err = await waitForConnectError(client);
      expect(err.message, testCase.label).toBe('UNAUTHORIZED');
    }

    currentNow = baseNow + 10_000;
  });

  it('authorizes conversation:join against membership verifier and fans out message & notification Pub/Sub events', async () => {
    const { port, pubsub, verifyMembership } = await bootServer();

    const alice = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    const bob = await connectSocket(port, {
      token: signRealtimeToken({ userId: BOB_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    const charlie = await connectSocket(port, {
      token: signRealtimeToken({ userId: CHARLIE_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    clients.push(alice, bob, charlie);

    // Alice joins CONV_ID (member -> ok); Charlie tries to join CONV_ID (non-member -> FORBIDDEN)
    const aliceJoinAck = await new Promise<ConversationRoomAck>((resolve) => {
      alice.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, resolve);
    });
    expect(aliceJoinAck).toEqual({ ok: true, conversationId: CONV_ID });

    const charlieJoinAck = await new Promise<ConversationRoomAck>((resolve) => {
      charlie.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, resolve);
    });
    expect(charlieJoinAck).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(verifyMembership).toHaveBeenCalledWith(ALICE_ID, CONV_ID);
    expect(verifyMembership).toHaveBeenCalledWith(CHARLIE_ID, CONV_ID);

    // Bob does NOT join CONV_ID yet, so Bob should still receive message:unread in user:<bob>
    const aliceMsgPromise = waitForEvent<RealtimeMessagePayload>(alice, SOCKET_EVENTS.MESSAGE_NEW);
    const bobUnreadPromise = waitForEvent<RealtimeMessageUnreadEvent>(
      bob,
      SOCKET_EVENTS.MESSAGE_UNREAD,
    );
    const aliceUnreadSpy = vi.fn();
    alice.on(SOCKET_EVENTS.MESSAGE_UNREAD, aliceUnreadSpy);
    const charlieMsgSpy = vi.fn();
    charlie.on(SOCKET_EVENTS.MESSAGE_NEW, charlieMsgSpy);

    const nowIso = '2026-12-02T10:00:00.000Z';
    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.MESSAGE, {
      conversationId: CONV_ID,
      recipientUserIds: [ALICE_ID, BOB_ID],
      message: {
        id: MSG_ID_1,
        conversationId: CONV_ID,
        senderId: ALICE_ID,
        senderName: 'Alice',
        senderUsername: 'alice',
        senderImage: null,
        body: 'Hello Bob!',
        createdAt: nowIso,
      },
    });

    const receivedMsg = await aliceMsgPromise;
    expect(receivedMsg.body).toBe('Hello Bob!');
    const bobUnread = await bobUnreadPromise;
    expect(bobUnread).toEqual({
      conversationId: CONV_ID,
      messageId: MSG_ID_1,
      senderId: ALICE_ID,
      senderName: 'Alice',
      senderUsername: 'alice',
      senderImage: null,
      body: 'Hello Bob!',
      createdAt: nowIso,
    });

    // Read watermark Pub/Sub reaches both conversation members AND reader's own user room
    const bobReadPromise = waitForEvent<{
      conversationId: string;
      userId: string;
      lastReadAt: string;
    }>(bob, SOCKET_EVENTS.CONVERSATION_READ);
    const aliceReadPromise = waitForEvent<{
      conversationId: string;
      userId: string;
      lastReadAt: string;
    }>(alice, SOCKET_EVENTS.CONVERSATION_READ);
    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.READ, {
      conversationId: CONV_ID,
      userId: BOB_ID,
      lastReadAt: nowIso,
    });
    await expect(bobReadPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: BOB_ID,
      lastReadAt: nowIso,
    });
    await expect(aliceReadPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: BOB_ID,
      lastReadAt: nowIso,
    });

    // Malformed Pub/Sub payload is safely dropped without crashing server
    await pubsub.publish(REDIS_CHANNELS.MESSAGE, '{not-json');
    await pubsub.publish(REDIS_CHANNELS.NOTIFICATION, JSON.stringify({ invalid: true }));

    // Notification Pub/Sub fans out to user:<recipientId>
    const bobNotifPromise = waitForEvent<RealtimeNotificationEvent>(
      bob,
      SOCKET_EVENTS.NOTIFICATION_NEW,
    );
    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.NOTIFICATION, {
      recipientId: BOB_ID,
      unreadCount: 4,
      notification: {
        id: NOTIF_ID,
        recipientId: BOB_ID,
        actorId: ALICE_ID,
        type: 'POST_LIKE',
        postId: POST_ID,
        commentId: null,
        isRead: false,
        createdAt: nowIso,
      },
    });

    const receivedNotif = await bobNotifPromise;
    expect(receivedNotif.notification.id).toBe(NOTIF_ID);
    expect(receivedNotif.unreadCount).toBe(4);

    // Sender did not receive unread badge for own message; outsider never received room message
    expect(aliceUnreadSpy).not.toHaveBeenCalled();
    expect(charlieMsgSpy).not.toHaveBeenCalled();
  });

  it('immediately evicts target user sockets on rt:control:evict and blocks subsequent messages', async () => {
    const { port, pubsub } = await bootServer();

    const alice = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    const bob = await connectSocket(port, {
      token: signRealtimeToken({ userId: BOB_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    clients.push(alice, bob);

    await new Promise<void>((resolve) => {
      alice.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, () => resolve());
    });
    await new Promise<void>((resolve) => {
      bob.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, () => resolve());
    });

    // Bob starts typing, then gets evicted -> Alice gets typing=false and Bob receives conversation:evicted
    const typingStartPromise = waitForEvent<TypingIndicatorEvent>(
      alice,
      SOCKET_EVENTS.TYPING_UPDATE,
    );
    bob.emit(SOCKET_EVENTS.TYPING_START, { conversationId: CONV_ID });
    await expect(typingStartPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: BOB_ID,
      isTyping: true,
    });

    const typingStopPromise = waitForEvent<TypingIndicatorEvent>(
      alice,
      SOCKET_EVENTS.TYPING_UPDATE,
    );
    const bobEvictedPromise = waitForEvent<RealtimeEvictEvent>(
      bob,
      SOCKET_EVENTS.CONVERSATION_EVICTED,
    );

    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.CONTROL_EVICT, {
      userId: BOB_ID,
      conversationId: CONV_ID,
      reason: 'removed',
    });

    await expect(bobEvictedPromise).resolves.toEqual({
      userId: BOB_ID,
      conversationId: CONV_ID,
      reason: 'removed',
    });
    await expect(typingStopPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: BOB_ID,
      isTyping: false,
    });

    // Subsequent message reaches Alice, NEVER Bob
    const bobLateMsgSpy = vi.fn();
    bob.on(SOCKET_EVENTS.MESSAGE_NEW, bobLateMsgSpy);
    const aliceNextMsgPromise = waitForEvent<RealtimeMessagePayload>(
      alice,
      SOCKET_EVENTS.MESSAGE_NEW,
    );

    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.MESSAGE, {
      conversationId: CONV_ID,
      recipientUserIds: [ALICE_ID],
      message: {
        id: MSG_ID_2,
        conversationId: CONV_ID,
        senderId: ALICE_ID,
        senderName: 'Alice',
        senderUsername: 'alice',
        senderImage: null,
        body: 'Private after kick',
        createdAt: '2026-12-02T10:05:00.000Z',
      },
    });

    await expect(aliceNextMsgPromise).resolves.toMatchObject({ body: 'Private after kick' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(bobLateMsgSpy).not.toHaveBeenCalled();
  });

  it('immediately force-disconnects sockets on rt:control:disconnect (session-scoped and user-wide)', async () => {
    const { port, pubsub } = await bootServer();

    const tab1 = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    const tab2 = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_2 }, TOKEN_SECRET).token,
    });
    clients.push(tab1, tab2);

    // 1. Session-scoped disconnect terminates ONLY tab1 (session 1)
    const tab1Notice = waitForEvent<RealtimeDisconnectedEvent>(
      tab1,
      SOCKET_EVENTS.REALTIME_DISCONNECTED,
    );
    const tab1Disconnect = waitForEvent<string>(tab1, 'disconnect');

    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.CONTROL_DISCONNECT, {
      userId: ALICE_ID,
      sessionId: SESSION_1,
      reason: 'session_revoked',
    });

    await expect(tab1Notice).resolves.toEqual({ reason: 'session_revoked' });
    await tab1Disconnect;
    expect(tab1.connected).toBe(false);
    expect(tab2.connected).toBe(true);

    // 2. User-wide disconnect (no sessionId) terminates all remaining sockets for userId
    const tab2Notice = waitForEvent<RealtimeDisconnectedEvent>(
      tab2,
      SOCKET_EVENTS.REALTIME_DISCONNECTED,
    );
    const tab2Disconnect = waitForEvent<string>(tab2, 'disconnect');

    await publishRealtimeEvent(pubsub, REDIS_CHANNELS.CONTROL_DISCONNECT, {
      userId: ALICE_ID,
      reason: 'account_deleted',
    });

    await expect(tab2Notice).resolves.toEqual({ reason: 'account_deleted' });
    await tab2Disconnect;
    expect(tab2.connected).toBe(false);
  });

  it('propagates online presence (multi-tab, heartbeat, query, subscribe) and typing indicators with zero DB calls', async () => {
    const { port, presenceRedis, verifyMembership } = await bootServer();

    // Watcher Bob subscribes to Alice's presence BEFORE Alice connects
    const bob = await connectSocket(port, {
      token: signRealtimeToken({ userId: BOB_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    clients.push(bob);

    const subAck = await new Promise<PresenceSubscriptionAck>((resolve) => {
      bob.emit(SOCKET_EVENTS.PRESENCE_SUBSCRIBE, { userIds: [ALICE_ID] }, resolve);
    });
    expect(subAck).toEqual({ ok: true, watchedCount: 1 });

    // Query shows Alice offline initially
    const initialQuery = await new Promise<PresenceQueryAck>((resolve) => {
      bob.emit(SOCKET_EVENTS.PRESENCE_QUERY, { userIds: [ALICE_ID, BOB_ID] }, resolve);
    });
    expect(initialQuery).toEqual({
      ok: true,
      statuses: {
        [ALICE_ID]: 'offline',
        [BOB_ID]: 'online',
      },
    });

    // Alice opens tab 1 -> Bob receives presence:update online
    const aliceOnlinePromise = waitForEvent<PresenceStatusEvent>(
      bob,
      SOCKET_EVENTS.PRESENCE_UPDATE,
    );
    const aliceTab1 = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_1 }, TOKEN_SECRET).token,
    });
    clients.push(aliceTab1);
    await expect(aliceOnlinePromise).resolves.toEqual({
      userId: ALICE_ID,
      status: 'online',
    });

    // Heartbeat refreshes 60s TTL in Redis
    const hbAck = await new Promise<PresenceHeartbeatAck>((resolve) => {
      aliceTab1.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {}, resolve);
    });
    expect(hbAck).toEqual({ ok: true, ttlSeconds: 60 });
    expect(presenceRedis.ttls.get(`presence:user:${ALICE_ID}`)).toBe(60);

    // Alice opens tab 2, then closes tab 1 -> still online (multi-tab)
    const aliceTab2 = await connectSocket(port, {
      token: signRealtimeToken({ userId: ALICE_ID, sessionId: SESSION_2 }, TOKEN_SECRET).token,
    });
    clients.push(aliceTab2);
    await new Promise((resolve) => setTimeout(resolve, 40));

    aliceTab1.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 60));

    const midQuery = await new Promise<PresenceQueryAck>((resolve) => {
      bob.emit(SOCKET_EVENTS.PRESENCE_QUERY, { userIds: [ALICE_ID] }, resolve);
    });
    expect(midQuery).toEqual({ ok: true, statuses: { [ALICE_ID]: 'online' } });

    // Zero DB calls occurred during all presence operations!
    expect(verifyMembership).not.toHaveBeenCalled();

    // Now join CONV_ID to test typing + disconnect auto-clear
    await new Promise<void>((resolve) => {
      bob.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, () => resolve());
    });
    await new Promise<void>((resolve) => {
      aliceTab2.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID }, () => resolve());
    });
    const callsAfterJoin = verifyMembership.mock.calls.length;

    const typingOnPromise = waitForEvent<TypingIndicatorEvent>(bob, SOCKET_EVENTS.TYPING_UPDATE);
    aliceTab2.emit(SOCKET_EVENTS.TYPING_START, { conversationId: CONV_ID });
    await expect(typingOnPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: ALICE_ID,
      isTyping: true,
    });

    // Disconnecting Alice's last tab clears typing AND emits presence offline
    const typingOffPromise = waitForEvent<TypingIndicatorEvent>(bob, SOCKET_EVENTS.TYPING_UPDATE);
    const aliceOfflinePromise = waitForEvent<PresenceStatusEvent>(
      bob,
      SOCKET_EVENTS.PRESENCE_UPDATE,
    );
    aliceTab2.disconnect();

    await expect(typingOffPromise).resolves.toEqual({
      conversationId: CONV_ID,
      userId: ALICE_ID,
      isTyping: false,
    });
    const offlineEvent = await aliceOfflinePromise;
    expect(offlineEvent.userId).toBe(ALICE_ID);
    expect(offlineEvent.status).toBe('offline');
    expect(typeof offlineEvent.lastSeenAt).toBe('string');

    // Typing and presence disconnect never touched the DB verifier
    expect(verifyMembership.mock.calls.length).toBe(callsAfterJoin);
  });
});
