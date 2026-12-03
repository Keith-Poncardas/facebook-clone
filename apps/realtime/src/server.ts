import http, { type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  conversationRoomActionSchema,
  type ConversationRoomAck,
  presenceQuerySchema,
  type PresenceHeartbeatAck,
  type PresenceQueryAck,
  presenceSubscriptionSchema,
  type PresenceSubscriptionAck,
  REALTIME_LIMITS,
  SOCKET_EVENTS,
  SOCKET_ROOMS,
  typingClientEventSchema,
} from '@repo/shared';
import {
  createLogger,
  type Logger,
  type RedisSubscriberLike,
  verifyRealtimeToken,
} from '@repo/shared/server';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type { ConversationMembershipVerifier } from './membership.js';
import { type PresenceRedisLike, PresenceStore } from './presence.js';
import {
  attachPubSubBridge,
  type PubSubBridgeHandle,
  type RealtimeSocketData,
} from './pubsub-bridge.js';

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Lightweight native Node HTTP health server.
 * Skips `/socket.io` paths when attached to Socket.IO so Engine.IO handles them cleanly.
 */
export function createHealthServer(): HttpServer {
  return http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (pathname.startsWith('/socket.io')) {
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'realtime',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  });
}

export interface CreateRealtimeServerOptions {
  allowedOrigins: readonly string[];
  tokenSecret: string;
  subscriber: RedisSubscriberLike;
  presenceRedis: PresenceRedisLike;
  verifyConversationMembership: ConversationMembershipVerifier;
  presenceTtlSeconds?: number;
  presenceKeyPrefix?: string;
  logger?: Logger;
  now?: () => number;
}

export interface RealtimeServerHandle {
  httpServer: HttpServer;
  io: SocketIOServer;
  presenceStore: PresenceStore;
  start: (port: number, host?: string) => Promise<{ port: number }>;
  close: () => Promise<void>;
}

function invokeAck<T>(ack: unknown, payload: T): void {
  if (typeof ack === 'function') {
    (ack as (value: T) => void)(payload);
  }
}

/**
 * Creates the standalone Node.js + Socket.IO realtime server with:
 * - Strict exact-origin CORS (`credentials: false`) and 16 KB frame cap
 * - Stateless 60s HS256 handshake token verification
 * - Read-only PostgreSQL membership verification on `conversation:join`
 * - Dedicated Redis Pub/Sub bridge (message, notification, evict, disconnect)
 * - Ephemeral Redis presence & in-room typing indicators (zero PostgreSQL access)
 */
export function createRealtimeServer(options: CreateRealtimeServerOptions): RealtimeServerHandle {
  const logger = options.logger ?? createLogger('realtime-server');
  const now = options.now ?? Date.now;
  const allowedOriginSet = new Set(options.allowedOrigins);

  const httpServer = createHealthServer();
  const presenceStore = new PresenceStore(options.presenceRedis, {
    ttlSeconds: options.presenceTtlSeconds,
    keyPrefix: options.presenceKeyPrefix,
  });

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (allowedOriginSet.has(origin)) {
          callback(null, true);
          return;
        }
        logger.warn('Rejected Socket.IO connection from disallowed CORS origin', {
          origin,
        });
        callback(new Error('CORS_ORIGIN_NOT_ALLOWED'));
      },
      methods: ['GET', 'POST'],
      credentials: false,
    },
    transports: ['websocket', 'polling'],
    pingInterval: 25_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: REALTIME_LIMITS.MAX_HTTP_BUFFER_BYTES,
  });

  // Stateless HS256 token handshake verification
  io.use((socket, next) => {
    const authPayload = socket.handshake.auth as Record<string, unknown> | undefined;
    const rawToken = authPayload?.token;
    const verified = verifyRealtimeToken(rawToken, options.tokenSecret, { nowMs: now() });

    if (!verified.valid) {
      logger.warn('Rejected unauthorized Socket.IO handshake', {
        reason: verified.reason,
      });
      next(new Error('UNAUTHORIZED'));
      return;
    }

    const socketData: RealtimeSocketData = {
      userId: verified.claims.sub,
      sessionId: verified.claims.sid,
      joinedConversations: new Set<string>(),
      typingConversations: new Set<string>(),
      watchedPresence: new Set<string>(),
    };
    socket.data = socketData;
    next();
  });

  io.on('connection', (socket: Socket) => {
    const data = socket.data as RealtimeSocketData;
    const { userId } = data;

    // Auto-join user's personal room synchronously before async presence call
    void socket.join(SOCKET_ROOMS.user(userId));

    const emitTypingStopped = (conversationId: string) => {
      if (!data.typingConversations.has(conversationId)) {
        return;
      }
      data.typingConversations.delete(conversationId);
      socket.to(SOCKET_ROOMS.conversation(conversationId)).emit(SOCKET_EVENTS.TYPING_UPDATE, {
        conversationId,
        userId,
        isTyping: false,
      });
    };

    // Register all client event handlers synchronously to avoid missing early events
    socket.on(
      SOCKET_EVENTS.CONVERSATION_JOIN,
      async (rawPayload: unknown, ack?: (res: ConversationRoomAck) => void) => {
        const parsed = conversationRoomActionSchema.safeParse(rawPayload);
        if (!parsed.success) {
          invokeAck<ConversationRoomAck>(ack, {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid conversationId.',
          });
          return;
        }

        const { conversationId } = parsed.data;
        try {
          const isMember = await options.verifyConversationMembership(userId, conversationId);
          if (!isMember) {
            invokeAck<ConversationRoomAck>(ack, {
              ok: false,
              code: 'FORBIDDEN',
              message: 'Not authorized to join this conversation.',
            });
            return;
          }

          if (socket.disconnected) {
            return;
          }

          await socket.join(SOCKET_ROOMS.conversation(conversationId));
          data.joinedConversations.add(conversationId);
          invokeAck<ConversationRoomAck>(ack, { ok: true, conversationId });
        } catch (error) {
          logger.error('Failed to verify conversation membership during join', {
            conversationId,
            error,
          });
          invokeAck<ConversationRoomAck>(ack, {
            ok: false,
            code: 'INTERNAL_ERROR',
            message: 'Could not join conversation right now.',
          });
        }
      },
    );

    socket.on(
      SOCKET_EVENTS.CONVERSATION_LEAVE,
      async (rawPayload: unknown, ack?: (res: ConversationRoomAck) => void) => {
        const parsed = conversationRoomActionSchema.safeParse(rawPayload);
        if (!parsed.success) {
          invokeAck<ConversationRoomAck>(ack, {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid conversationId.',
          });
          return;
        }

        const { conversationId } = parsed.data;
        emitTypingStopped(conversationId);
        await socket.leave(SOCKET_ROOMS.conversation(conversationId));
        data.joinedConversations.delete(conversationId);
        invokeAck<ConversationRoomAck>(ack, { ok: true, conversationId });
      },
    );

    const handleTypingEvent = (
      isTyping: boolean,
      rawPayload: unknown,
      ack?: (res: { ok: boolean; code?: string; message?: string }) => void,
    ) => {
      const parsed = typingClientEventSchema.safeParse(rawPayload);
      if (!parsed.success) {
        invokeAck(ack, {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: 'Invalid conversationId.',
        });
        return;
      }

      const { conversationId } = parsed.data;
      const convRoom = SOCKET_ROOMS.conversation(conversationId);
      if (!socket.rooms.has(convRoom)) {
        invokeAck(ack, {
          ok: false,
          code: 'FORBIDDEN',
          message: 'Join the conversation room before sending typing events.',
        });
        return;
      }

      if (isTyping) {
        data.typingConversations.add(conversationId);
      } else {
        data.typingConversations.delete(conversationId);
      }

      socket.to(convRoom).emit(SOCKET_EVENTS.TYPING_UPDATE, {
        conversationId,
        userId,
        isTyping,
      });
      invokeAck(ack, { ok: true });
    };

    socket.on(SOCKET_EVENTS.TYPING_START, (rawPayload: unknown, ack?: (res: unknown) => void) => {
      handleTypingEvent(true, rawPayload, ack);
    });

    socket.on(SOCKET_EVENTS.TYPING_STOP, (rawPayload: unknown, ack?: (res: unknown) => void) => {
      handleTypingEvent(false, rawPayload, ack);
    });

    socket.on(
      SOCKET_EVENTS.PRESENCE_HEARTBEAT,
      async (_payload?: unknown, ack?: (res: PresenceHeartbeatAck) => void) => {
        try {
          const { ttlSeconds } = await presenceStore.refreshHeartbeat(userId, socket.id);
          invokeAck<PresenceHeartbeatAck>(ack, { ok: true, ttlSeconds });
        } catch (error) {
          logger.warn('Presence heartbeat refresh failed', { error });
          invokeAck<PresenceHeartbeatAck>(ack, {
            ok: false,
            code: 'INTERNAL_ERROR',
            message: 'Presence refresh failed.',
          });
        }
      },
    );

    socket.on(
      SOCKET_EVENTS.PRESENCE_QUERY,
      async (rawPayload: unknown, ack?: (res: PresenceQueryAck) => void) => {
        const parsed = presenceQuerySchema.safeParse(rawPayload);
        if (!parsed.success) {
          invokeAck<PresenceQueryAck>(ack, {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid userIds list.',
          });
          return;
        }

        try {
          const statuses = await presenceStore.queryStatuses(parsed.data.userIds);
          invokeAck<PresenceQueryAck>(ack, { ok: true, statuses });
        } catch (error) {
          logger.warn('Presence query failed', { error });
          invokeAck<PresenceQueryAck>(ack, {
            ok: false,
            code: 'INTERNAL_ERROR',
            message: 'Presence lookup failed.',
          });
        }
      },
    );

    socket.on(
      SOCKET_EVENTS.PRESENCE_SUBSCRIBE,
      async (rawPayload: unknown, ack?: (res: PresenceSubscriptionAck) => void) => {
        const parsed = presenceSubscriptionSchema.safeParse(rawPayload);
        if (!parsed.success) {
          invokeAck<PresenceSubscriptionAck>(ack, {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid userIds list.',
          });
          return;
        }

        const uniqueNewIds = Array.from(new Set(parsed.data.userIds)).filter(
          (id) => !data.watchedPresence.has(id),
        );

        if (
          data.watchedPresence.size + uniqueNewIds.length >
          REALTIME_LIMITS.PRESENCE_WATCH_MAX_USERS
        ) {
          invokeAck<PresenceSubscriptionAck>(ack, {
            ok: false,
            code: 'LIMIT_EXCEEDED',
            message: `Cannot watch more than ${REALTIME_LIMITS.PRESENCE_WATCH_MAX_USERS} users at once.`,
          });
          return;
        }

        for (const targetId of uniqueNewIds) {
          await socket.join(SOCKET_ROOMS.presence(targetId));
          data.watchedPresence.add(targetId);
        }

        invokeAck<PresenceSubscriptionAck>(ack, {
          ok: true,
          watchedCount: data.watchedPresence.size,
        });
      },
    );

    socket.on(
      SOCKET_EVENTS.PRESENCE_UNSUBSCRIBE,
      async (rawPayload: unknown, ack?: (res: PresenceSubscriptionAck) => void) => {
        const parsed = presenceSubscriptionSchema.safeParse(rawPayload);
        if (!parsed.success) {
          invokeAck<PresenceSubscriptionAck>(ack, {
            ok: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid userIds list.',
          });
          return;
        }

        for (const targetId of new Set(parsed.data.userIds)) {
          if (data.watchedPresence.has(targetId)) {
            await socket.leave(SOCKET_ROOMS.presence(targetId));
            data.watchedPresence.delete(targetId);
          }
        }

        invokeAck<PresenceSubscriptionAck>(ack, {
          ok: true,
          watchedCount: data.watchedPresence.size,
        });
      },
    );

    socket.on('disconnect', () => {
      // Clear any active typing indicators for rooms this socket was typing in
      const activeTypingRooms = Array.from(data.typingConversations);
      data.typingConversations.clear();
      for (const conversationId of activeTypingRooms) {
        io.to(SOCKET_ROOMS.conversation(conversationId)).emit(SOCKET_EVENTS.TYPING_UPDATE, {
          conversationId,
          userId,
          isTyping: false,
        });
      }

      void presenceStore
        .markDisconnected(userId, socket.id)
        .then(({ becameOffline }) => {
          if (becameOffline) {
            io.to(SOCKET_ROOMS.presence(userId)).emit(SOCKET_EVENTS.PRESENCE_UPDATE, {
              userId,
              status: 'offline',
              lastSeenAt: new Date(now()).toISOString(),
            });
          }
        })
        .catch((error) => {
          logger.warn('Failed to update presence on socket disconnect', { error });
        });
    });

    // Register presence in Redis (rolling back immediately if socket already disconnected)
    void presenceStore
      .markConnected(userId, socket.id)
      .then(({ becameOnline }) => {
        if (socket.disconnected) {
          return presenceStore.markDisconnected(userId, socket.id).then(() => undefined);
        }
        if (becameOnline) {
          io.to(SOCKET_ROOMS.presence(userId)).emit(SOCKET_EVENTS.PRESENCE_UPDATE, {
            userId,
            status: 'online',
          });
        }
        return undefined;
      })
      .catch((error) => {
        logger.warn('Failed to register presence on socket connect', { error });
      });
  });

  let bridgeHandle: PubSubBridgeHandle | null = null;
  let closed = false;

  return {
    httpServer,
    io,
    presenceStore,
    async start(port: number, host?: string): Promise<{ port: number }> {
      if (!bridgeHandle) {
        bridgeHandle = await attachPubSubBridge({
          io,
          subscriber: options.subscriber,
          logger,
        });
      }

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          httpServer.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        if (host) {
          httpServer.listen(port, host);
        } else {
          httpServer.listen(port);
        }
      });

      const address = httpServer.address() as AddressInfo | null;
      return { port: address?.port ?? port };
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;

      if (bridgeHandle) {
        const current = bridgeHandle;
        bridgeHandle = null;
        await current.close();
      }

      await new Promise<void>((resolve) => {
        io.close(() => resolve());
      });

      if (httpServer.listening) {
        await new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}
