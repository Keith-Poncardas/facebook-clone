'use client';

import * as React from 'react';
import {
  type ConversationRoomAck,
  type PresenceQueryAck,
  type PresenceStatus,
  type PresenceStatusEvent,
  REALTIME_LIMITS,
  type RealtimeConversationReadEvent,
  type RealtimeDisconnectedEvent,
  type RealtimeEvictEvent,
  type RealtimeMessagePayload,
  type RealtimeMessageUnreadEvent,
  type RealtimeNotificationEvent,
  SOCKET_EVENTS,
  type TypingIndicatorEvent,
} from '@repo/shared';
import { io, type ManagerOptions, type SocketOptions } from 'socket.io-client';

export type RealtimeConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export type RealtimeTokenFetchResult =
  | { status: 'ok'; token: string }
  | { status: 'unauthorized' }
  | { status: 'error' };

export type RealtimeTokenFetcher = () => Promise<RealtimeTokenFetchResult>;

export interface RealtimeSocketLike {
  connected: boolean;
  io?: {
    opts?: {
      reconnection?: boolean;
    };
  };
  connect(): unknown;
  disconnect(): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(): unknown;
}

export type RealtimeSocketFactory = (
  url: string,
  options: Partial<ManagerOptions & SocketOptions>,
) => RealtimeSocketLike;

export interface RealtimeContextValue {
  status: RealtimeConnectionStatus;
  isConnected: boolean;
  joinConversation: (conversationId: string) => Promise<ConversationRoomAck>;
  leaveConversation: (conversationId: string) => Promise<ConversationRoomAck>;
  emitTypingStart: (conversationId: string) => void;
  emitTypingStop: (conversationId: string) => void;
  queryPresence: (userIds: string[]) => Promise<Record<string, PresenceStatus>>;
  subscribePresence: (userIds: string[]) => void;
  unsubscribePresence: (userIds: string[]) => void;
  onMessageNew: (listener: (payload: RealtimeMessagePayload) => void) => () => void;
  onMessageUnread: (listener: (payload: RealtimeMessageUnreadEvent) => void) => () => void;
  onConversationRead: (listener: (payload: RealtimeConversationReadEvent) => void) => () => void;
  onNotificationNew: (listener: (payload: RealtimeNotificationEvent) => void) => () => void;
  onTypingUpdate: (listener: (payload: TypingIndicatorEvent) => void) => () => void;
  onPresenceUpdate: (listener: (payload: PresenceStatusEvent) => void) => () => void;
  onConversationEvicted: (listener: (payload: RealtimeEvictEvent) => void) => () => void;
  onDisconnected: (listener: (payload: RealtimeDisconnectedEvent) => void) => () => void;
  reconnect: () => void;
}

export interface RealtimeProviderProps {
  userId: string;
  realtimeUrl?: string | null;
  heartbeatIntervalMs?: number;
  tokenFetcher?: RealtimeTokenFetcher;
  socketFactory?: RealtimeSocketFactory;
  children: React.ReactNode;
}

async function defaultFetchRealtimeToken(): Promise<RealtimeTokenFetchResult> {
  try {
    const response = await fetch('/api/realtime/token', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
      },
    });

    if (response.status === 401 || response.status === 403) {
      return { status: 'unauthorized' };
    }

    if (!response.ok) {
      return { status: 'error' };
    }

    const data = (await response.json()) as { token?: unknown };
    if (typeof data.token !== 'string' || data.token.length === 0) {
      return { status: 'error' };
    }

    return { status: 'ok', token: data.token };
  } catch {
    return { status: 'error' };
  }
}

function defaultSocketFactory(
  url: string,
  options: Partial<ManagerOptions & SocketOptions>,
): RealtimeSocketLike {
  return io(url, options) as unknown as RealtimeSocketLike;
}

function disableSocketReconnection(socket: RealtimeSocketLike): void {
  if (socket.io?.opts) {
    socket.io.opts.reconnection = false;
  }
}

const NOOP_UNSUBSCRIBE = () => undefined;

const FALLBACK_REALTIME_CONTEXT: RealtimeContextValue = {
  status: 'idle',
  isConnected: false,
  joinConversation: async () => ({
    ok: false,
    code: 'INTERNAL_ERROR',
    message: 'Realtime connection is not available.',
  }),
  leaveConversation: async (conversationId) => ({ ok: true, conversationId }),
  emitTypingStart: () => undefined,
  emitTypingStop: () => undefined,
  queryPresence: async (userIds) =>
    Object.fromEntries(userIds.map((id) => [id, 'offline' as PresenceStatus])),
  subscribePresence: () => undefined,
  unsubscribePresence: () => undefined,
  onMessageNew: () => NOOP_UNSUBSCRIBE,
  onMessageUnread: () => NOOP_UNSUBSCRIBE,
  onConversationRead: () => NOOP_UNSUBSCRIBE,
  onNotificationNew: () => NOOP_UNSUBSCRIBE,
  onTypingUpdate: () => NOOP_UNSUBSCRIBE,
  onPresenceUpdate: () => NOOP_UNSUBSCRIBE,
  onConversationEvicted: () => NOOP_UNSUBSCRIBE,
  onDisconnected: () => NOOP_UNSUBSCRIBE,
  reconnect: () => undefined,
};

const RealtimeContext = React.createContext<RealtimeContextValue>(FALLBACK_REALTIME_CONTEXT);

function emitWithAck<T>(
  socket: RealtimeSocketLike,
  event: string,
  payload: unknown,
  fallback: T,
  timeoutMs = 5_000,
): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);

    try {
      socket.emit(event, payload, (ack: T) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(ack ?? fallback);
        }
      });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      }
    }
  });
}

export function RealtimeProvider({
  userId,
  realtimeUrl,
  heartbeatIntervalMs = REALTIME_LIMITS.HEARTBEAT_INTERVAL_MS,
  tokenFetcher = defaultFetchRealtimeToken,
  socketFactory = defaultSocketFactory,
  children,
}: RealtimeProviderProps) {
  const resolvedUrl = (realtimeUrl ?? process.env.NEXT_PUBLIC_REALTIME_URL ?? '').trim();
  const isEnabled = Boolean(userId && resolvedUrl);
  const [connectionState, setConnectionState] = React.useState<RealtimeConnectionStatus>(() =>
    isEnabled ? 'connecting' : 'idle',
  );
  const [reconnectNonce, setReconnectNonce] = React.useState(0);
  const status: RealtimeConnectionStatus = isEnabled ? connectionState : 'idle';

  const socketRef = React.useRef<RealtimeSocketLike | null>(null);
  const joinedConversationsRef = React.useRef<Set<string>>(new Set());
  const watchedPresenceRef = React.useRef<Set<string>>(new Set());
  const tokenFetcherRef = React.useRef(tokenFetcher);
  const socketFactoryRef = React.useRef(socketFactory);

  React.useEffect(() => {
    tokenFetcherRef.current = tokenFetcher;
    socketFactoryRef.current = socketFactory;
  }, [tokenFetcher, socketFactory]);

  const messageNewListeners = React.useRef<Set<(payload: RealtimeMessagePayload) => void>>(
    new Set(),
  );
  const messageUnreadListeners = React.useRef<Set<(payload: RealtimeMessageUnreadEvent) => void>>(
    new Set(),
  );
  const conversationReadListeners = React.useRef<
    Set<(payload: RealtimeConversationReadEvent) => void>
  >(new Set());
  const notificationNewListeners = React.useRef<Set<(payload: RealtimeNotificationEvent) => void>>(
    new Set(),
  );
  const typingUpdateListeners = React.useRef<Set<(payload: TypingIndicatorEvent) => void>>(
    new Set(),
  );
  const presenceUpdateListeners = React.useRef<Set<(payload: PresenceStatusEvent) => void>>(
    new Set(),
  );
  const conversationEvictedListeners = React.useRef<Set<(payload: RealtimeEvictEvent) => void>>(
    new Set(),
  );
  const disconnectedListeners = React.useRef<Set<(payload: RealtimeDisconnectedEvent) => void>>(
    new Set(),
  );

  React.useEffect(() => {
    if (!isEnabled) {
      return;
    }

    let disposed = false;
    let halted = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const clearHeartbeat = () => {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const socket = socketFactoryRef.current(resolvedUrl, {
      autoConnect: true,
      withCredentials: false,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 15_000,
      auth: (cb) => {
        if (disposed || halted) {
          cb({});
          return;
        }

        void tokenFetcherRef.current().then((result) => {
          if (disposed || halted) {
            cb({});
            return;
          }

          if (result.status === 'unauthorized') {
            halted = true;
            clearHeartbeat();
            disableSocketReconnection(socket);
            setConnectionState('disconnected');
            socket.disconnect();
            cb({});
            return;
          }

          if (result.status === 'ok') {
            cb({ token: result.token });
            return;
          }

          cb({});
        });
      },
    });

    socketRef.current = socket;

    const onConnect = () => {
      if (disposed || halted) {
        return;
      }
      setConnectionState('connected');

      clearHeartbeat();
      heartbeatTimer = setInterval(() => {
        if (!disposed && socket.connected) {
          socket.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {});
        }
      }, heartbeatIntervalMs);

      // Transparently re-join active conversations and presence subscriptions on reconnect
      for (const conversationId of joinedConversationsRef.current) {
        socket.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId });
      }
      const watchedIds = Array.from(watchedPresenceRef.current);
      if (watchedIds.length > 0) {
        for (let i = 0; i < watchedIds.length; i += REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS) {
          socket.emit(SOCKET_EVENTS.PRESENCE_SUBSCRIBE, {
            userIds: watchedIds.slice(i, i + REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS),
          });
        }
      }
    };

    const onDisconnect = () => {
      clearHeartbeat();
      if (disposed) {
        return;
      }
      setConnectionState(halted ? 'disconnected' : 'reconnecting');
    };

    const onConnectError = () => {
      clearHeartbeat();
      if (disposed) {
        return;
      }
      if (halted) {
        disableSocketReconnection(socket);
        socket.disconnect();
        setConnectionState('disconnected');
      } else {
        setConnectionState('reconnecting');
      }
    };

    const handleMessageNew = (payload: unknown) => {
      for (const listener of messageNewListeners.current) {
        listener(payload as RealtimeMessagePayload);
      }
    };

    const handleMessageUnread = (payload: unknown) => {
      for (const listener of messageUnreadListeners.current) {
        listener(payload as RealtimeMessageUnreadEvent);
      }
    };

    const handleConversationRead = (payload: unknown) => {
      for (const listener of conversationReadListeners.current) {
        listener(payload as RealtimeConversationReadEvent);
      }
    };

    const handleNotificationNew = (payload: unknown) => {
      for (const listener of notificationNewListeners.current) {
        listener(payload as RealtimeNotificationEvent);
      }
    };

    const handleTypingUpdate = (payload: unknown) => {
      for (const listener of typingUpdateListeners.current) {
        listener(payload as TypingIndicatorEvent);
      }
    };

    const handlePresenceUpdate = (payload: unknown) => {
      for (const listener of presenceUpdateListeners.current) {
        listener(payload as PresenceStatusEvent);
      }
    };

    const handleConversationEvicted = (payload: unknown) => {
      const evict = payload as RealtimeEvictEvent;
      if (evict?.conversationId) {
        joinedConversationsRef.current.delete(evict.conversationId);
      }
      for (const listener of conversationEvictedListeners.current) {
        listener(evict);
      }
    };

    const handleRealtimeDisconnected = (payload: unknown) => {
      halted = true;
      clearHeartbeat();
      disableSocketReconnection(socket);
      setConnectionState('disconnected');
      const event = payload as RealtimeDisconnectedEvent;
      for (const listener of disconnectedListeners.current) {
        listener(event);
      }
      socket.disconnect();
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on(SOCKET_EVENTS.MESSAGE_NEW, handleMessageNew);
    socket.on(SOCKET_EVENTS.MESSAGE_UNREAD, handleMessageUnread);
    socket.on(SOCKET_EVENTS.CONVERSATION_READ, handleConversationRead);
    socket.on(SOCKET_EVENTS.NOTIFICATION_NEW, handleNotificationNew);
    socket.on(SOCKET_EVENTS.TYPING_UPDATE, handleTypingUpdate);
    socket.on(SOCKET_EVENTS.PRESENCE_UPDATE, handlePresenceUpdate);
    socket.on(SOCKET_EVENTS.CONVERSATION_EVICTED, handleConversationEvicted);
    socket.on(SOCKET_EVENTS.REALTIME_DISCONNECTED, handleRealtimeDisconnected);

    return () => {
      disposed = true;
      clearHeartbeat();
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off(SOCKET_EVENTS.MESSAGE_NEW, handleMessageNew);
      socket.off(SOCKET_EVENTS.MESSAGE_UNREAD, handleMessageUnread);
      socket.off(SOCKET_EVENTS.CONVERSATION_READ, handleConversationRead);
      socket.off(SOCKET_EVENTS.NOTIFICATION_NEW, handleNotificationNew);
      socket.off(SOCKET_EVENTS.TYPING_UPDATE, handleTypingUpdate);
      socket.off(SOCKET_EVENTS.PRESENCE_UPDATE, handlePresenceUpdate);
      socket.off(SOCKET_EVENTS.CONVERSATION_EVICTED, handleConversationEvicted);
      socket.off(SOCKET_EVENTS.REALTIME_DISCONNECTED, handleRealtimeDisconnected);
      disableSocketReconnection(socket);
      socket.disconnect();
      if (socketRef.current === socket) {
        socketRef.current = null;
      }
    };
  }, [isEnabled, userId, resolvedUrl, heartbeatIntervalMs, reconnectNonce]);

  const joinConversation = React.useCallback(
    async (conversationId: string): Promise<ConversationRoomAck> => {
      joinedConversationsRef.current.add(conversationId);
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        return { ok: true, conversationId };
      }

      const ack = await emitWithAck<ConversationRoomAck>(
        socket,
        SOCKET_EVENTS.CONVERSATION_JOIN,
        { conversationId },
        {
          ok: false,
          code: 'INTERNAL_ERROR',
          message: 'Timed out joining conversation.',
        },
      );

      if (!ack.ok) {
        joinedConversationsRef.current.delete(conversationId);
      }

      return ack;
    },
    [],
  );

  const leaveConversation = React.useCallback(
    async (conversationId: string): Promise<ConversationRoomAck> => {
      joinedConversationsRef.current.delete(conversationId);
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        return { ok: true, conversationId };
      }

      return emitWithAck<ConversationRoomAck>(
        socket,
        SOCKET_EVENTS.CONVERSATION_LEAVE,
        { conversationId },
        { ok: true, conversationId },
      );
    },
    [],
  );

  const emitTypingStart = React.useCallback((conversationId: string) => {
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit(SOCKET_EVENTS.TYPING_START, { conversationId });
    }
  }, []);

  const emitTypingStop = React.useCallback((conversationId: string) => {
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit(SOCKET_EVENTS.TYPING_STOP, { conversationId });
    }
  }, []);

  const queryPresence = React.useCallback(
    async (userIds: string[]): Promise<Record<string, PresenceStatus>> => {
      const uniqueIds = Array.from(new Set(userIds)).slice(
        0,
        REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS,
      );
      const offlineMap = Object.fromEntries(
        uniqueIds.map((id) => [id, 'offline' as PresenceStatus]),
      );

      const socket = socketRef.current;
      if (!socket || !socket.connected || uniqueIds.length === 0) {
        return offlineMap;
      }

      const ack = await emitWithAck<PresenceQueryAck>(
        socket,
        SOCKET_EVENTS.PRESENCE_QUERY,
        { userIds: uniqueIds },
        { ok: true, statuses: offlineMap },
      );

      return ack.ok ? ack.statuses : offlineMap;
    },
    [],
  );

  const subscribePresence = React.useCallback((userIds: string[]) => {
    const uniqueIds = Array.from(new Set(userIds)).slice(
      0,
      REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS,
    );
    if (uniqueIds.length === 0) {
      return;
    }
    for (const id of uniqueIds) {
      watchedPresenceRef.current.add(id);
    }
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit(SOCKET_EVENTS.PRESENCE_SUBSCRIBE, { userIds: uniqueIds });
    }
  }, []);

  const unsubscribePresence = React.useCallback((userIds: string[]) => {
    const uniqueIds = Array.from(new Set(userIds)).slice(
      0,
      REALTIME_LIMITS.PRESENCE_QUERY_MAX_USERS,
    );
    if (uniqueIds.length === 0) {
      return;
    }
    for (const id of uniqueIds) {
      watchedPresenceRef.current.delete(id);
    }
    const socket = socketRef.current;
    if (socket?.connected) {
      socket.emit(SOCKET_EVENTS.PRESENCE_UNSUBSCRIBE, { userIds: uniqueIds });
    }
  }, []);

  const onMessageNew = React.useCallback((listener: (payload: RealtimeMessagePayload) => void) => {
    messageNewListeners.current.add(listener);
    return () => {
      messageNewListeners.current.delete(listener);
    };
  }, []);

  const onMessageUnread = React.useCallback(
    (listener: (payload: RealtimeMessageUnreadEvent) => void) => {
      messageUnreadListeners.current.add(listener);
      return () => {
        messageUnreadListeners.current.delete(listener);
      };
    },
    [],
  );

  const onConversationRead = React.useCallback(
    (listener: (payload: RealtimeConversationReadEvent) => void) => {
      conversationReadListeners.current.add(listener);
      return () => {
        conversationReadListeners.current.delete(listener);
      };
    },
    [],
  );

  const onNotificationNew = React.useCallback(
    (listener: (payload: RealtimeNotificationEvent) => void) => {
      notificationNewListeners.current.add(listener);
      return () => {
        notificationNewListeners.current.delete(listener);
      };
    },
    [],
  );

  const onTypingUpdate = React.useCallback((listener: (payload: TypingIndicatorEvent) => void) => {
    typingUpdateListeners.current.add(listener);
    return () => {
      typingUpdateListeners.current.delete(listener);
    };
  }, []);

  const onPresenceUpdate = React.useCallback((listener: (payload: PresenceStatusEvent) => void) => {
    presenceUpdateListeners.current.add(listener);
    return () => {
      presenceUpdateListeners.current.delete(listener);
    };
  }, []);

  const onConversationEvicted = React.useCallback(
    (listener: (payload: RealtimeEvictEvent) => void) => {
      conversationEvictedListeners.current.add(listener);
      return () => {
        conversationEvictedListeners.current.delete(listener);
      };
    },
    [],
  );

  const onDisconnected = React.useCallback(
    (listener: (payload: RealtimeDisconnectedEvent) => void) => {
      disconnectedListeners.current.add(listener);
      return () => {
        disconnectedListeners.current.delete(listener);
      };
    },
    [],
  );

  const reconnect = React.useCallback(() => {
    if (isEnabled) {
      setConnectionState('connecting');
    }
    setReconnectNonce((value) => value + 1);
  }, [isEnabled]);

  const value = React.useMemo<RealtimeContextValue>(
    () => ({
      status,
      isConnected: status === 'connected',
      joinConversation,
      leaveConversation,
      emitTypingStart,
      emitTypingStop,
      queryPresence,
      subscribePresence,
      unsubscribePresence,
      onMessageNew,
      onMessageUnread,
      onConversationRead,
      onNotificationNew,
      onTypingUpdate,
      onPresenceUpdate,
      onConversationEvicted,
      onDisconnected,
      reconnect,
    }),
    [
      status,
      joinConversation,
      leaveConversation,
      emitTypingStart,
      emitTypingStop,
      queryPresence,
      subscribePresence,
      unsubscribePresence,
      onMessageNew,
      onMessageUnread,
      onConversationRead,
      onNotificationNew,
      onTypingUpdate,
      onPresenceUpdate,
      onConversationEvicted,
      onDisconnected,
      reconnect,
    ],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  return React.useContext(RealtimeContext);
}
