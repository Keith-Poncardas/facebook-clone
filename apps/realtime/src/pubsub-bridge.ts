import {
  REDIS_CHANNELS,
  SOCKET_EVENTS,
  SOCKET_ROOMS,
  type RealtimeConversationReadEvent,
  type RealtimeDisconnectEvent,
  type RealtimeEvictEvent,
  type RealtimeMessageEvent,
  type RealtimeNotificationEvent,
} from '@repo/shared';
import {
  createLogger,
  type Logger,
  type RedisSubscriberLike,
  subscribeRealtimeEvent,
} from '@repo/shared/server';
import type { Server as SocketIOServer } from 'socket.io';

export interface RealtimeSocketData {
  userId: string;
  sessionId: string;
  joinedConversations: Set<string>;
  typingConversations: Set<string>;
  watchedPresence: Set<string>;
}

export interface PubSubBridgeHandle {
  close: () => Promise<void>;
}

export interface AttachPubSubBridgeOptions {
  io: SocketIOServer;
  subscriber: RedisSubscriberLike;
  logger?: Logger;
}

/**
 * Connects the dedicated Redis Pub/Sub subscriber to Socket.IO room fan-out
 * and immediate room-eviction / force-disconnect control channels.
 */
export async function attachPubSubBridge(
  options: AttachPubSubBridgeOptions,
): Promise<PubSubBridgeHandle> {
  const { io, subscriber } = options;
  const logger = options.logger ?? createLogger('realtime-pubsub-bridge');

  const unsubscribers: Array<() => Promise<void>> = [];

  // 1. rt:events:message -> conv:<id> (message:new) + user:<recipient> (message:unread)
  unsubscribers.push(
    await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.MESSAGE,
      (payload: RealtimeMessageEvent) => {
        const room = SOCKET_ROOMS.conversation(payload.conversationId);
        io.to(room).emit(SOCKET_EVENTS.MESSAGE_NEW, payload.message);

        const uniqueRecipients = new Set(payload.recipientUserIds);
        for (const recipientUserId of uniqueRecipients) {
          if (recipientUserId === payload.message.senderId) {
            continue;
          }
          io.to(SOCKET_ROOMS.user(recipientUserId)).emit(SOCKET_EVENTS.MESSAGE_UNREAD, {
            conversationId: payload.conversationId,
            messageId: payload.message.id,
            senderId: payload.message.senderId,
            senderName: payload.message.senderName,
            senderUsername: payload.message.senderUsername,
            senderImage: payload.message.senderImage,
            body: payload.message.body,
            ...(payload.message.hasStorySnapshot !== undefined
              ? { hasStorySnapshot: payload.message.hasStorySnapshot }
              : {}),
            ...(payload.message.storySnapshot !== undefined
              ? { storySnapshot: payload.message.storySnapshot }
              : {}),
            createdAt: payload.message.createdAt,
          });
        }
      },
      logger,
    ),
  );

  // 1b. rt:events:read -> conv:<id> + user:<readerId> (conversation:read) for live seen avatars & multi-tab/sidebar read sync
  unsubscribers.push(
    await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.READ,
      (payload: RealtimeConversationReadEvent) => {
        const room = SOCKET_ROOMS.conversation(payload.conversationId);
        io.to(room)
          .to(SOCKET_ROOMS.user(payload.userId))
          .emit(SOCKET_EVENTS.CONVERSATION_READ, payload);
      },
      logger,
    ),
  );

  // 2. rt:events:notification -> user:<recipientId> (notification:new)
  unsubscribers.push(
    await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.NOTIFICATION,
      (payload: RealtimeNotificationEvent) => {
        io.to(SOCKET_ROOMS.user(payload.recipientId)).emit(
          SOCKET_EVENTS.NOTIFICATION_NEW,
          payload,
        );
      },
      logger,
    ),
  );

  // 3. rt:control:evict -> immediately remove user sockets from conv:<id> & clear typing
  unsubscribers.push(
    await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.CONTROL_EVICT,
      async (payload: RealtimeEvictEvent) => {
        const userRoom = SOCKET_ROOMS.user(payload.userId);
        const convRoom = SOCKET_ROOMS.conversation(payload.conversationId);
        const sockets = await io.in(userRoom).fetchSockets();

        for (const socket of sockets) {
          const data = socket.data as Partial<RealtimeSocketData>;

          if (data.typingConversations?.has(payload.conversationId)) {
            data.typingConversations.delete(payload.conversationId);
            io.to(convRoom).emit(SOCKET_EVENTS.TYPING_UPDATE, {
              conversationId: payload.conversationId,
              userId: payload.userId,
              isTyping: false,
            });
          }

          socket.leave(convRoom);
          data.joinedConversations?.delete(payload.conversationId);
          socket.emit(SOCKET_EVENTS.CONVERSATION_EVICTED, payload);
        }
      },
      logger,
    ),
  );

  // 4. rt:control:disconnect -> immediately terminate matching active sockets
  unsubscribers.push(
    await subscribeRealtimeEvent(
      subscriber,
      REDIS_CHANNELS.CONTROL_DISCONNECT,
      async (payload: RealtimeDisconnectEvent) => {
        const userRoom = SOCKET_ROOMS.user(payload.userId);
        const sockets = await io.in(userRoom).fetchSockets();

        for (const socket of sockets) {
          const data = socket.data as Partial<RealtimeSocketData>;
          if (payload.sessionId && data.sessionId !== payload.sessionId) {
            continue;
          }

          socket.emit(SOCKET_EVENTS.REALTIME_DISCONNECTED, {
            reason: payload.reason,
          });
          socket.disconnect(true);
        }
      },
      logger,
    ),
  );

  return {
    async close(): Promise<void> {
      await Promise.allSettled(unsubscribers.map((unsubscribe) => unsubscribe()));
    },
  };
}
