'use client';

import * as React from 'react';
import {
  type PresenceStatus,
  type RealtimeMessagePayload,
  type RealtimeMessageUnreadEvent,
} from '@repo/shared';
import { MessageCircle } from 'lucide-react';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  type ConversationSummaryDto,
  DELETED_USER_DISPLAY_NAME,
  dispatchMessengerMobileThreadOpen,
  dispatchUnreadMessagesCount,
  type MarkConversationReadResultDto,
  type MessageDto,
  type PaginatedConversationsDto,
  type PaginatedMessagesDto,
} from '@/lib/messaging-types';
import {
  playIncomingMessageSound,
  primeNotificationAudio,
} from '@/lib/notification-sound';
import {
  consumeRecentRealtimeArrival,
  recordAuthoritativeUnreadCount,
  recordOptimisticUnreadCount,
  recordRealtimeUnreadArrival,
} from '@/lib/unread-badge-store';
import { cn } from '@/lib/utils';
import { ChatThread, type TypingParticipant } from './chat-thread';
import { ConversationList } from './conversation-list';
import { GroupInfoDialog } from './group-info-dialog';
import { NewDirectDialog } from './new-direct-dialog';
import { NewGroupDialog } from './new-group-dialog';

export interface MessengerViewProps {
  currentUser: {
    id: string;
    name: string;
    username: string;
    image: string | null;
  };
  initialConversations: ConversationSummaryDto[];
  initialNextCursor: string | null;
  initialTotalUnread: number;
  initialSelectedConversationId?: string | null;
  initialSelectedMessages?: MessageDto[];
  initialSelectedMessagesCursor?: string | null;
}

function toChronologicalAscending(itemsNewestFirst: readonly MessageDto[]): MessageDto[] {
  return [...itemsNewestFirst].reverse();
}

function mergeDeduplicatedMessages(
  existingAsc: readonly MessageDto[],
  incoming: readonly MessageDto[],
  prepend = false,
): MessageDto[] {
  const seen = new Set(existingAsc.map((m) => m.id));
  const fresh = incoming.filter((m) => !seen.has(m.id));
  if (fresh.length === 0) {
    return [...existingAsc];
  }
  const combined = prepend ? [...fresh, ...existingAsc] : [...existingAsc, ...fresh];
  return combined.sort((a, b) => {
    const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

function realtimePayloadToMessageDto(payload: RealtimeMessagePayload): MessageDto {
  const hasSender = Boolean(payload.senderId && payload.senderName && payload.senderUsername);
  return {
    id: payload.id,
    conversationId: payload.conversationId,
    senderId: payload.senderId,
    sender: hasSender
      ? {
        id: payload.senderId!,
        name: payload.senderName!,
        username: payload.senderUsername!,
        image: payload.senderImage,
      }
      : null,
    senderDisplayName: hasSender ? payload.senderName! : DELETED_USER_DISPLAY_NAME,
    body: payload.body,
    hasStorySnapshot: payload.hasStorySnapshot ?? Boolean(payload.storySnapshot),
    storySnapshot: payload.storySnapshot ?? null,
    createdAt: payload.createdAt,
  };
}

function unreadEventToMessageDto(event: RealtimeMessageUnreadEvent): MessageDto | null {
  if (typeof event.body !== 'string') {
    return null;
  }
  const hasSender = Boolean(event.senderId && event.senderName && event.senderUsername);
  return {
    id: event.messageId,
    conversationId: event.conversationId,
    senderId: event.senderId,
    sender: hasSender
      ? {
          id: event.senderId!,
          name: event.senderName!,
          username: event.senderUsername!,
          image: event.senderImage ?? null,
        }
      : null,
    senderDisplayName:
      event.senderId && event.senderName ? event.senderName : DELETED_USER_DISPLAY_NAME,
    body: event.body,
    hasStorySnapshot: event.hasStorySnapshot ?? Boolean(event.storySnapshot),
    storySnapshot: event.storySnapshot ?? null,
    createdAt: event.createdAt,
  };
}

function hasUnreadLatestMessageForUser(
  conv: ConversationSummaryDto | undefined,
  currentUserId: string,
): boolean {
  if (!conv) {
    return false;
  }
  if (conv.unreadCount > 0) {
    return true;
  }
  if (!conv.lastMessage || conv.lastMessage.senderId === currentUserId) {
    return false;
  }
  const myParticipant = conv.participants.find((p) => p.userId === currentUserId);
  if (!myParticipant) {
    return false;
  }
  const lastMsgMs = Date.parse(conv.lastMessage.createdAt);
  const lastReadMs = Date.parse(myParticipant.lastReadAt);
  return Number.isFinite(lastMsgMs) && Number.isFinite(lastReadMs) && lastMsgMs > lastReadMs;
}

function sortConversationsByLatest(
  list: readonly ConversationSummaryDto[],
): ConversationSummaryDto[] {
  return [...list].sort((a, b) => {
    const aTime = Date.parse(a.lastMessageAt ?? a.createdAt);
    const bTime = Date.parse(b.lastMessageAt ?? b.createdAt);
    if (bTime !== aTime) {
      return bTime - aTime;
    }
    return b.id.localeCompare(a.id);
  });
}

export function MessengerView({
  currentUser,
  initialConversations,
  initialNextCursor,
  initialTotalUnread,
  initialSelectedConversationId = null,
  initialSelectedMessages = [],
  initialSelectedMessagesCursor = null,
}: MessengerViewProps) {
  const {
    status: realtimeStatus,
    isConnected,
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
    onTypingUpdate,
    onPresenceUpdate,
    onConversationEvicted,
  } = useRealtime();

  const [conversations, setConversations] =
    React.useState<ConversationSummaryDto[]>(initialConversations);
  const [inboxCursor, setInboxCursor] = React.useState<string | null>(initialNextCursor);
  const [loadingMoreInbox, setLoadingMoreInbox] = React.useState(false);

  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(
    initialSelectedConversationId,
  );
  const [mobileShowThread, setMobileShowThread] = React.useState<boolean>(
    Boolean(initialSelectedConversationId),
  );

  const [messagesByConv, setMessagesByConv] = React.useState<Record<string, MessageDto[]>>(() =>
    initialSelectedConversationId
      ? {
        [initialSelectedConversationId]: toChronologicalAscending(initialSelectedMessages),
      }
      : {},
  );
  const [messageCursorByConv, setMessageCursorByConv] = React.useState<
    Record<string, string | null>
  >(() =>
    initialSelectedConversationId
      ? {
        [initialSelectedConversationId]: initialSelectedMessagesCursor,
      }
      : {},
  );
  const loadedMessagesRef = React.useRef<Record<string, boolean>>(
    initialSelectedConversationId ? { [initialSelectedConversationId]: true } : {},
  );
  const initialSsrSelectedIdRef = React.useRef<string | null>(initialSelectedConversationId);
  const pendingReadRef = React.useRef<Set<string>>(new Set());
  const sawRealtimeDropRef = React.useRef<boolean>(false);

  const [loadingMessages, setLoadingMessages] = React.useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const [sendError, setSendError] = React.useState<string | null>(null);

  const [presenceMap, setPresenceMap] = React.useState<Record<string, PresenceStatus>>({});
  const [typingByConv, setTypingByConv] = React.useState<Record<string, string[]>>({});
  const [evictedByConv, setEvictedByConv] = React.useState<Record<string, string>>({});

  const [newDirectOpen, setNewDirectOpen] = React.useState(false);
  const [newGroupOpen, setNewGroupOpen] = React.useState(false);
  const [groupInfoOpen, setGroupInfoOpen] = React.useState(false);

  const activeConvIdRef = React.useRef<string | null>(activeConversationId);
  const conversationsRef = React.useRef<ConversationSummaryDto[]>(conversations);
  const totalUnreadRef = React.useRef<number>(initialTotalUnread);
  const typingStopTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingEmitRef = React.useRef<number>(0);
  const isLocallyTypingRef = React.useRef<boolean>(false);
  const remoteTypingTimersRef = React.useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  React.useEffect(() => {
    primeNotificationAudio();
  }, []);

  React.useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);

  React.useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // Keep AppShell mobile chrome synchronized for edge-to-edge native thread view
  React.useEffect(() => {
    dispatchMessengerMobileThreadOpen(mobileShowThread);
    return () => {
      dispatchMessengerMobileThreadOpen(false);
    };
  }, [mobileShowThread]);

  const activeConversation = React.useMemo(
    () => conversations.find((conv) => conv.id === activeConversationId) ?? null,
    [conversations, activeConversationId],
  );

  const markReadOnServer = React.useCallback(
    async (conversationId: string) => {
      try {
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/read`,
          {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
          },
        );
        if (!response.ok) {
          return;
        }
        const data = (await response.json()) as MarkConversationReadResultDto;
        totalUnreadRef.current = data.totalUnreadMessages;
        recordAuthoritativeUnreadCount('messages', data.totalUnreadMessages, {
          userId: currentUser.id,
        });
        dispatchUnreadMessagesCount(data.totalUnreadMessages);
        setConversations((prev) =>
          prev.map((conv) =>
            conv.id === conversationId
              ? {
                ...conv,
                unreadCount: 0,
                participants: conv.participants.map((p) =>
                  p.userId === currentUser.id ? { ...p, lastReadAt: data.lastReadAt } : p,
                ),
              }
              : conv,
          ),
        );
      } catch {
        // ignore transient network errors on read watermark
      }
    },
    [currentUser.id],
  );

  const refreshInbox = React.useCallback(async () => {
    try {
      const response = await fetch('/api/conversations?limit=20', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as PaginatedConversationsDto;
      const openConvId = activeConvIdRef.current;
      const normalizedItems = openConvId
        ? data.items.map((conv) =>
            conv.id === openConvId ? { ...conv, unreadCount: 0 } : conv,
          )
        : data.items;
      setConversations(normalizedItems);
      setInboxCursor(data.nextCursor);
      totalUnreadRef.current = data.totalUnreadMessages;
      recordAuthoritativeUnreadCount('messages', data.totalUnreadMessages, {
        userId: currentUser.id,
      });
      dispatchUnreadMessagesCount(data.totalUnreadMessages);
    } catch {
      // ignore transient inbox refresh failures
    }
  }, [currentUser.id]);

  const fetchLatestMessagesForConversation = React.useCallback(
    async (
      convId: string,
      options: { showSpinner?: boolean; isCancelled?: () => boolean } = {},
    ) => {
      if (options.showSpinner) {
        setLoadingMessages(true);
      }
      try {
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(convId)}/messages?limit=30`,
          {
            credentials: 'same-origin',
            cache: 'no-store',
          },
        );
        if (!response.ok || options.isCancelled?.()) {
          return;
        }
        const data = (await response.json()) as PaginatedMessagesDto;
        if (options.isCancelled?.()) {
          return;
        }
        const ascending = toChronologicalAscending(data.items);
        setMessagesByConv((prev) => ({
          ...prev,
          [convId]: mergeDeduplicatedMessages(prev[convId] ?? [], ascending),
        }));
        setMessageCursorByConv((prev) => ({
          ...prev,
          [convId]: data.nextCursor,
        }));
        loadedMessagesRef.current[convId] = true;

        const newest = ascending[ascending.length - 1];
        if (newest) {
          setConversations((prev) =>
            sortConversationsByLatest(
              prev.map((conv) => {
                if (conv.id !== convId) {
                  return conv;
                }
                const existingMs = conv.lastMessageAt ? Date.parse(conv.lastMessageAt) : 0;
                const newestMs = Date.parse(newest.createdAt);
                const isNewer = !Number.isFinite(existingMs) || newestMs >= existingMs;
                return {
                  ...conv,
                  ...(isNewer
                    ? {
                        lastMessage: {
                          id: newest.id,
                          senderId: newest.senderId,
                          senderDisplayName: newest.senderDisplayName,
                          body: newest.body,
                          createdAt: newest.createdAt,
                        },
                        lastMessageAt: newest.createdAt,
                      }
                    : {}),
                  unreadCount: activeConvIdRef.current === convId ? 0 : conv.unreadCount,
                };
              }),
            ),
          );

          // If a newer message from another user arrived before opening/syncing, advance watermark.
          if (activeConvIdRef.current === convId && newest.senderId !== currentUser.id) {
            const existingConv = conversationsRef.current.find((c) => c.id === convId);
            const myParticipant = existingConv?.participants.find(
              (p) => p.userId === currentUser.id,
            );
            const myReadMs = myParticipant ? Date.parse(myParticipant.lastReadAt) : 0;
            const newestMs = Date.parse(newest.createdAt);
            if (!Number.isFinite(myReadMs) || newestMs > myReadMs) {
              void markReadOnServer(convId);
            }
          }
        }
      } catch {
        // ignore transient fetch errors
      } finally {
        if (options.showSpinner && !options.isCancelled?.()) {
          setLoadingMessages(false);
        }
      }
    },
    [currentUser.id, markReadOnServer],
  );

  // Reconcile inbox & active thread if a live message arrived right before navigation,
  // or when returning to the tab / restoring from browser bfcache.
  React.useEffect(() => {
    if (consumeRecentRealtimeArrival('messages', { userId: currentUser.id })) {
      void refreshInbox();
      if (activeConvIdRef.current) {
        void fetchLatestMessagesForConversation(activeConvIdRef.current, { showSpinner: false });
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshInbox();
        if (activeConvIdRef.current) {
          void fetchLatestMessagesForConversation(activeConvIdRef.current, { showSpinner: false });
        }
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void refreshInbox();
        if (activeConvIdRef.current) {
          void fetchLatestMessagesForConversation(activeConvIdRef.current, { showSpinner: false });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [currentUser.id, fetchLatestMessagesForConversation, refreshInbox]);

  // Reconcile after a Socket.IO drop/reconnect so missed messages appear immediately.
  React.useEffect(() => {
    if (realtimeStatus === 'reconnecting' || realtimeStatus === 'disconnected') {
      sawRealtimeDropRef.current = true;
      return;
    }
    if (realtimeStatus === 'connected' && sawRealtimeDropRef.current) {
      sawRealtimeDropRef.current = false;
      void refreshInbox();
      if (activeConvIdRef.current) {
        void fetchLatestMessagesForConversation(activeConvIdRef.current, { showSpinner: false });
      }
    }
  }, [realtimeStatus, fetchLatestMessagesForConversation, refreshInbox]);

  // Join active Socket.IO room, clear unread watermark, & load/refresh message history
  React.useEffect(() => {
    if (!activeConversationId) {
      return;
    }

    const convId = activeConversationId;
    let cancelled = false;

    void joinConversation(convId);

    const existingConv = conversationsRef.current.find((c) => c.id === convId);
    const hadPendingOptimisticRead = pendingReadRef.current.delete(convId);
    if (hadPendingOptimisticRead || hasUnreadLatestMessageForUser(existingConv, currentUser.id)) {
      if (existingConv && existingConv.unreadCount > 0) {
        const nextTotalUnread = Math.max(0, totalUnreadRef.current - existingConv.unreadCount);
        totalUnreadRef.current = nextTotalUnread;
        recordOptimisticUnreadCount('messages', nextTotalUnread, { userId: currentUser.id });
        dispatchUnreadMessagesCount(nextTotalUnread);
        setConversations((prev) =>
          prev.map((conv) => (conv.id === convId ? { ...conv, unreadCount: 0 } : conv)),
        );
      }
      void markReadOnServer(convId);
    }

    // Skip duplicate fetch only on initial SSR hydration of the initially selected thread;
    // every subsequent switch or re-open always fetches fresh messages (silently if already cached).
    const isInitialSsrSelected = initialSsrSelectedIdRef.current === convId;
    if (isInitialSsrSelected) {
      initialSsrSelectedIdRef.current = null;
    } else {
      const showSpinner = !loadedMessagesRef.current[convId];
      void fetchLatestMessagesForConversation(convId, {
        showSpinner,
        isCancelled: () => cancelled,
      });
    }

    return () => {
      cancelled = true;
      if (typingStopTimerRef.current !== null) {
        clearTimeout(typingStopTimerRef.current);
        typingStopTimerRef.current = null;
      }
      if (isLocallyTypingRef.current) {
        isLocallyTypingRef.current = false;
        emitTypingStop(convId);
      }
      void leaveConversation(convId);
    };
  }, [
    activeConversationId,
    currentUser.id,
    emitTypingStop,
    fetchLatestMessagesForConversation,
    isConnected,
    joinConversation,
    leaveConversation,
    markReadOnServer,
  ]);

  // Subscribe to presence for DM partners and active group members
  const watchedUserIdsKey = React.useMemo(() => {
    const idSet = new Set<string>();
    for (const conv of conversations) {
      if (conv.type === 'DIRECT' && conv.otherUser) {
        idSet.add(conv.otherUser.id);
      }
    }
    if (activeConversation) {
      for (const participant of activeConversation.participants) {
        if (participant.userId !== currentUser.id) {
          idSet.add(participant.userId);
        }
      }
    }
    return Array.from(idSet).sort().join(',');
  }, [conversations, activeConversation, currentUser.id]);

  React.useEffect(() => {
    const userIds = watchedUserIdsKey ? watchedUserIdsKey.split(',') : [];
    if (userIds.length === 0) {
      return;
    }

    let cancelled = false;
    subscribePresence(userIds);

    void queryPresence(userIds).then((statuses) => {
      if (!cancelled) {
        setPresenceMap((prev) => ({ ...prev, ...statuses }));
      }
    });

    const offPresence = onPresenceUpdate((event) => {
      if (userIds.includes(event.userId)) {
        setPresenceMap((prev) => ({ ...prev, [event.userId]: event.status }));
      }
    });

    return () => {
      cancelled = true;
      offPresence();
      unsubscribePresence(userIds);
    };
  }, [
    watchedUserIdsKey,
    isConnected,
    onPresenceUpdate,
    queryPresence,
    subscribePresence,
    unsubscribePresence,
  ]);

  // Subscribe to live message, unread, read watermark, typing, and eviction events
  React.useEffect(() => {
    const timers = remoteTypingTimersRef.current;

    const clearRemoteTyping = (conversationId: string, userId: string) => {
      const key = `${conversationId}:${userId}`;
      const existingTimer = timers.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
        timers.delete(key);
      }
      setTypingByConv((prev) => {
        const list = prev[conversationId];
        if (!list || !list.includes(userId)) {
          return prev;
        }
        return {
          ...prev,
          [conversationId]: list.filter((id) => id !== userId),
        };
      });
    };

    const offMessageNew = onMessageNew((payload) => {
      const dto = realtimePayloadToMessageDto(payload);
      const convId = dto.conversationId;

      setMessagesByConv((prev) => ({
        ...prev,
        [convId]: mergeDeduplicatedMessages(prev[convId] ?? [], [dto]),
      }));

      if (dto.senderId) {
        clearRemoteTyping(convId, dto.senderId);
      }

      const isCurrentlyOpen = activeConvIdRef.current === convId;
      const isFromOther = dto.senderId !== currentUser.id;

      if (isFromOther) {
        playIncomingMessageSound(dto.id);
      }

      setConversations((prev) => {
        const exists = prev.some((c) => c.id === convId);
        if (!exists) {
          void refreshInbox();
          return prev;
        }
        const updated = prev.map((conv) =>
          conv.id === convId
            ? {
              ...conv,
              lastMessage: {
                id: dto.id,
                senderId: dto.senderId,
                senderDisplayName: dto.senderDisplayName,
                body: dto.body,
                hasStorySnapshot: dto.hasStorySnapshot,
                createdAt: dto.createdAt,
              },
              lastMessageAt: dto.createdAt,
              unreadCount: isCurrentlyOpen ? 0 : conv.unreadCount,
              participants: dto.senderId
                ? conv.participants.map((p) =>
                  p.userId === dto.senderId ? { ...p, lastReadAt: dto.createdAt } : p,
                )
                : conv.participants,
            }
            : conv,
        );
        return sortConversationsByLatest(updated);
      });

      if (isCurrentlyOpen && isFromOther) {
        void markReadOnServer(convId);
      }
    });

    const offMessageUnread = onMessageUnread((event) => {
      if (event.senderId === currentUser.id) {
        return;
      }

      playIncomingMessageSound(event.messageId);

      const previewMessageDto = unreadEventToMessageDto(event);
      const previewLastMessage = previewMessageDto
        ? {
            id: previewMessageDto.id,
            senderId: previewMessageDto.senderId,
            senderDisplayName: previewMessageDto.senderDisplayName,
            body: previewMessageDto.body,
            hasStorySnapshot: previewMessageDto.hasStorySnapshot,
            createdAt: previewMessageDto.createdAt,
          }
        : null;

      // If this conversation is currently open, recover cleanly even if room join was still in flight.
      if (activeConvIdRef.current === event.conversationId) {
        if (previewMessageDto) {
          setMessagesByConv((prev) => ({
            ...prev,
            [event.conversationId]: mergeDeduplicatedMessages(prev[event.conversationId] ?? [], [
              previewMessageDto,
            ]),
          }));
          if (previewMessageDto.senderId) {
            clearRemoteTyping(event.conversationId, previewMessageDto.senderId);
          }
          setConversations((prev) =>
            sortConversationsByLatest(
              prev.map((conv) =>
                conv.id === event.conversationId
                  ? {
                      ...conv,
                      lastMessage: previewLastMessage ?? conv.lastMessage,
                      lastMessageAt: event.createdAt,
                      unreadCount: 0,
                    }
                  : conv,
              ),
            ),
          );
        } else {
          void fetchLatestMessagesForConversation(event.conversationId, { showSpinner: false });
        }
        void markReadOnServer(event.conversationId);
        return;
      }

      const exists = conversationsRef.current.some((c) => c.id === event.conversationId);
      if (!exists) {
        void refreshInbox();
        return;
      }

      totalUnreadRef.current += 1;
      recordRealtimeUnreadArrival('messages', {
        userId: currentUser.id,
        count: totalUnreadRef.current,
      });
      dispatchUnreadMessagesCount(totalUnreadRef.current);

      if (previewMessageDto && loadedMessagesRef.current[event.conversationId]) {
        setMessagesByConv((prev) => ({
          ...prev,
          [event.conversationId]: mergeDeduplicatedMessages(prev[event.conversationId] ?? [], [
            previewMessageDto,
          ]),
        }));
      }

      setConversations((prev) => {
        const updated = prev.map((conv) =>
          conv.id === event.conversationId
            ? {
              ...conv,
              unreadCount: conv.unreadCount + 1,
              lastMessageAt: event.createdAt,
              ...(previewLastMessage ? { lastMessage: previewLastMessage } : {}),
            }
            : conv,
        );
        return sortConversationsByLatest(updated);
      });

      // Backward-compatible fallback if realtime server did not include preview text yet.
      if (!previewLastMessage) {
        void refreshInbox();
      }
    });

    const offConversationRead = onConversationRead((event) => {
      const isSelfRead = event.userId === currentUser.id;
      let clearedUnreadDelta = 0;

      setConversations((prev) =>
        prev.map((conv) => {
          if (conv.id !== event.conversationId) {
            return conv;
          }
          if (isSelfRead && conv.unreadCount > 0) {
            clearedUnreadDelta = conv.unreadCount;
          }
          return {
            ...conv,
            unreadCount: isSelfRead ? 0 : conv.unreadCount,
            participants: conv.participants.map((participant) => {
              if (participant.userId !== event.userId) {
                return participant;
              }
              const currentMs = Date.parse(participant.lastReadAt);
              const nextMs = Date.parse(event.lastReadAt);
              if (Number.isFinite(currentMs) && Number.isFinite(nextMs) && nextMs < currentMs) {
                return participant;
              }
              return { ...participant, lastReadAt: event.lastReadAt };
            }),
          };
        }),
      );

      if (isSelfRead && clearedUnreadDelta > 0) {
        const nextTotal = Math.max(0, totalUnreadRef.current - clearedUnreadDelta);
        totalUnreadRef.current = nextTotal;
        recordAuthoritativeUnreadCount('messages', nextTotal, { userId: currentUser.id });
        dispatchUnreadMessagesCount(nextTotal);
      }
    });

    const offTyping = onTypingUpdate((event) => {
      if (event.userId === currentUser.id) {
        return;
      }
      const key = `${event.conversationId}:${event.userId}`;
      const existingTimer = timers.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
        timers.delete(key);
      }

      if (event.isTyping) {
        setTypingByConv((prev) => {
          const list = prev[event.conversationId] ?? [];
          if (list.includes(event.userId)) {
            return prev;
          }
          return {
            ...prev,
            [event.conversationId]: [...list, event.userId],
          };
        });

        const expiryTimer = setTimeout(() => {
          clearRemoteTyping(event.conversationId, event.userId);
        }, 6_000);
        timers.set(key, expiryTimer);
      } else {
        clearRemoteTyping(event.conversationId, event.userId);
      }
    });

    const offEvicted = onConversationEvicted((event) => {
      const notice =
        event.reason === 'removed'
          ? 'You were removed from this group.'
          : event.reason === 'left'
            ? 'You left this group.'
            : 'This conversation is no longer available.';

      setTypingByConv((prev) => ({ ...prev, [event.conversationId]: [] }));
      setEvictedByConv((prev) => ({ ...prev, [event.conversationId]: notice }));

      if (activeConvIdRef.current !== event.conversationId) {
        setConversations((prev) => prev.filter((conv) => conv.id !== event.conversationId));
      } else {
        setGroupInfoOpen(false);
      }
    });

    return () => {
      offMessageNew();
      offMessageUnread();
      offConversationRead();
      offTyping();
      offEvicted();
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, [
    currentUser.id,
    fetchLatestMessagesForConversation,
    markReadOnServer,
    onConversationEvicted,
    onConversationRead,
    onMessageNew,
    onMessageUnread,
    onTypingUpdate,
    refreshInbox,
  ]);

  function selectConversation(conversationId: string) {
    if (activeConversationId && evictedByConv[activeConversationId]) {
      setConversations((prev) => prev.filter((c) => c.id !== activeConversationId));
    }

    const targetConv = conversationsRef.current.find((c) => c.id === conversationId);
    if (targetConv && targetConv.unreadCount > 0) {
      const nextTotalUnread = Math.max(0, totalUnreadRef.current - targetConv.unreadCount);
      totalUnreadRef.current = nextTotalUnread;
      recordOptimisticUnreadCount('messages', nextTotalUnread, { userId: currentUser.id });
      dispatchUnreadMessagesCount(nextTotalUnread);
      setConversations((prev) =>
        prev.map((conv) => (conv.id === conversationId ? { ...conv, unreadCount: 0 } : conv)),
      );
      if (activeConversationId === conversationId) {
        void markReadOnServer(conversationId);
      } else {
        pendingReadRef.current.add(conversationId);
      }
    }

    setActiveConversationId(conversationId);
    setMobileShowThread(true);
    setSendError(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('c', conversationId);
      window.history.replaceState(null, '', url.toString());
    }
  }

  function handleBackMobile() {
    if (activeConversationId && evictedByConv[activeConversationId]) {
      setConversations((prev) => prev.filter((c) => c.id !== activeConversationId));
    }
    setActiveConversationId(null);
    setMobileShowThread(false);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('c');
      window.history.replaceState(null, '', url.toString());
    }
  }

  function handleConversationCreatedOrSelected(conversation: ConversationSummaryDto) {
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== conversation.id);
      return sortConversationsByLatest([conversation, ...filtered]);
    });
    selectConversation(conversation.id);
  }

  function handleConversationUpdated(updated: ConversationSummaryDto) {
    setConversations((prev) =>
      prev.map((conv) => (conv.id === updated.id ? updated : conv)),
    );
  }

  function handleLeftGroup(conversationId: string) {
    setConversations((prev) => prev.filter((conv) => conv.id !== conversationId));
    if (activeConversationId === conversationId) {
      setActiveConversationId(null);
      setMobileShowThread(false);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('c');
        window.history.replaceState(null, '', url.toString());
      }
    }
  }

  async function handleLoadMoreInbox() {
    if (!inboxCursor || loadingMoreInbox) {
      return;
    }
    setLoadingMoreInbox(true);
    try {
      const response = await fetch(
        `/api/conversations?cursor=${encodeURIComponent(inboxCursor)}&limit=20`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as PaginatedConversationsDto;
      setConversations((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...data.items.filter((c) => !seen.has(c.id))];
      });
      setInboxCursor(data.nextCursor);
    } finally {
      setLoadingMoreInbox(false);
    }
  }

  async function handleLoadOlderMessages() {
    if (!activeConversationId || loadingOlderMessages) {
      return;
    }
    const cursor = messageCursorByConv[activeConversationId];
    if (!cursor) {
      return;
    }

    const convId = activeConversationId;
    setLoadingOlderMessages(true);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(convId)}/messages?cursor=${encodeURIComponent(cursor)}&limit=30`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as PaginatedMessagesDto;
      setMessagesByConv((prev) => ({
        ...prev,
        [convId]: mergeDeduplicatedMessages(
          prev[convId] ?? [],
          toChronologicalAscending(data.items),
          true,
        ),
      }));
      setMessageCursorByConv((prev) => ({
        ...prev,
        [convId]: data.nextCursor,
      }));
    } finally {
      setLoadingOlderMessages(false);
    }
  }

  async function handleSendMessage(body: string): Promise<boolean> {
    if (!activeConversationId || sending) {
      return false;
    }
    const convId = activeConversationId;
    setSending(true);
    setSendError(null);

    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(convId)}/messages`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ body }),
        },
      );

      const payload = (await response.json().catch(() => ({}))) as {
        message?: MessageDto;
        error?: { message?: string };
      };

      if (!response.ok || !payload.message) {
        setSendError(payload.error?.message ?? 'Could not send message.');
        return false;
      }

      const created = payload.message;
      setMessagesByConv((prev) => ({
        ...prev,
        [convId]: mergeDeduplicatedMessages(prev[convId] ?? [], [created]),
      }));
      setConversations((prev) =>
        sortConversationsByLatest(
          prev.map((conv) =>
            conv.id === convId
              ? {
                ...conv,
                lastMessage: {
                  id: created.id,
                  senderId: created.senderId,
                  senderDisplayName: created.senderDisplayName,
                  body: created.body,
                  createdAt: created.createdAt,
                },
                lastMessageAt: created.createdAt,
                unreadCount: 0,
              }
              : conv,
          ),
        ),
      );
      return true;
    } catch {
      setSendError('Network error while sending message.');
      return false;
    } finally {
      setSending(false);
    }
  }

  const handleTypingActivity = React.useCallback(() => {
    const convId = activeConvIdRef.current;
    if (!convId) {
      return;
    }

    const now = Date.now();
    if (!isLocallyTypingRef.current || now - lastTypingEmitRef.current > 2_000) {
      isLocallyTypingRef.current = true;
      lastTypingEmitRef.current = now;
      emitTypingStart(convId);
    }

    if (typingStopTimerRef.current !== null) {
      clearTimeout(typingStopTimerRef.current);
    }
    typingStopTimerRef.current = setTimeout(() => {
      typingStopTimerRef.current = null;
      if (isLocallyTypingRef.current && activeConvIdRef.current) {
        isLocallyTypingRef.current = false;
        emitTypingStop(activeConvIdRef.current);
      }
    }, 3_000);
  }, [emitTypingStart, emitTypingStop]);

  const handleTypingStopped = React.useCallback(() => {
    if (typingStopTimerRef.current !== null) {
      clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (isLocallyTypingRef.current && activeConvIdRef.current) {
      isLocallyTypingRef.current = false;
      emitTypingStop(activeConvIdRef.current);
    }
  }, [emitTypingStop]);

  const activeTypingParticipants = React.useMemo<TypingParticipant[]>(() => {
    if (!activeConversation) {
      return [];
    }
    const typingIds = typingByConv[activeConversation.id] ?? [];
    return typingIds.map((uid) => {
      const participant = activeConversation.participants.find((p) => p.userId === uid);
      return {
        userId: uid,
        name: participant?.name ?? 'Someone',
        username: participant?.username ?? 'user',
        image: participant?.image ?? null,
      };
    });
  }, [activeConversation, typingByConv]);

  return (
    <div
      data-testid="messenger-workspace"
      className="grid h-full w-full overflow-hidden bg-card md:grid-cols-[340px_minmax(0,1fr)] md:border-x md:border-border lg:grid-cols-[360px_minmax(0,1fr)]"
    >
      {/* Left Pane: Conversation Inbox (Desktop always visible; Mobile visible when no thread open) */}
      <div
        className={cn(
          'h-full min-h-0 min-w-0 md:block md:border-r md:border-border',
          mobileShowThread ? 'hidden' : 'block',
        )}
      >
        <ConversationList
          conversations={conversations}
          activeConversationId={activeConversationId}
          currentUserId={currentUser.id}
          presenceMap={presenceMap}
          nextCursor={inboxCursor}
          loadingMore={loadingMoreInbox}
          onSelectConversation={selectConversation}
          onLoadMore={() => void handleLoadMoreInbox()}
          onOpenNewDirect={() => setNewDirectOpen(true)}
          onOpenNewGroup={() => setNewGroupOpen(true)}
        />
      </div>

      {/* Right Pane: Active Thread or Borderless Empty State */}
      <div
        className={cn(
          'h-full min-h-0 min-w-0 md:flex md:flex-col',
          mobileShowThread ? 'flex flex-col' : 'hidden',
        )}
      >
        {activeConversation ? (
          <ChatThread
            key={activeConversation.id}
            conversation={activeConversation}
            currentUserId={currentUser.id}
            messages={messagesByConv[activeConversation.id] ?? []}
            loadingMessages={loadingMessages}
            loadingOlder={loadingOlderMessages}
            hasOlderMessages={Boolean(messageCursorByConv[activeConversation.id])}
            presenceMap={presenceMap}
            typingParticipants={activeTypingParticipants}
            evictedNotice={evictedByConv[activeConversation.id] ?? null}
            sending={sending}
            sendError={sendError}
            onBackMobile={handleBackMobile}
            onOpenGroupInfo={() => setGroupInfoOpen(true)}
            onLoadOlder={() => void handleLoadOlderMessages()}
            onSendMessage={handleSendMessage}
            onTypingActivity={handleTypingActivity}
            onTypingStopped={handleTypingStopped}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center bg-card p-6">
            <EmptyState
              icon={<MessageCircle className="size-6" aria-hidden="true" />}
              title="Select a conversation"
              description="Choose an existing chat on the left or start a new direct or group conversation."
              className="border-0 bg-transparent shadow-none"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button type="button" size="sm" onClick={() => setNewDirectOpen(true)}>
                    New Chat
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setNewGroupOpen(true)}
                  >
                    New Group
                  </Button>
                </div>
              }
            />
          </div>
        )}
      </div>

      <NewDirectDialog
        open={newDirectOpen}
        currentUserId={currentUser.id}
        onOpenChange={setNewDirectOpen}
        onConversationReady={handleConversationCreatedOrSelected}
      />

      <NewGroupDialog
        open={newGroupOpen}
        currentUserId={currentUser.id}
        onOpenChange={setNewGroupOpen}
        onGroupCreated={handleConversationCreatedOrSelected}
      />

      {activeConversation && activeConversation.type === 'GROUP' ? (
        <GroupInfoDialog
          open={groupInfoOpen}
          conversation={activeConversation}
          currentUserId={currentUser.id}
          presenceMap={presenceMap}
          onOpenChange={setGroupInfoOpen}
          onConversationUpdated={handleConversationUpdated}
          onLeftGroup={handleLeftGroup}
        />
      ) : null}
    </div>
  );
}
