// @vitest-environment jsdom
import * as React from 'react';
import {
  type PresenceStatus,
  type PresenceStatusEvent,
  type RealtimeConversationReadEvent,
  type RealtimeEvictEvent,
  type RealtimeMessagePayload,
  type RealtimeMessageUnreadEvent,
  type TypingIndicatorEvent,
} from '@repo/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ConversationSummaryDto, type MessageDto } from '@/lib/messaging-types';
import * as notificationSound from '@/lib/notification-sound';
import { MessengerView } from '../messenger-view';

const USER_A = '019501a0-0000-7000-8000-000000000001';
const USER_B = '019501a0-0000-7000-8000-000000000002';
const CONV_DM = '019501a0-0000-7000-8000-000000000010';
const CONV_GROUP = '019501a0-0000-7000-8000-000000000020';

type ListenerMap = {
  messageNew: Set<(p: RealtimeMessagePayload) => void>;
  messageUnread: Set<(p: RealtimeMessageUnreadEvent) => void>;
  conversationRead: Set<(p: RealtimeConversationReadEvent) => void>;
  typing: Set<(p: TypingIndicatorEvent) => void>;
  presence: Set<(p: PresenceStatusEvent) => void>;
  evicted: Set<(p: RealtimeEvictEvent) => void>;
};

const listeners: ListenerMap = {
  messageNew: new Set(),
  messageUnread: new Set(),
  conversationRead: new Set(),
  typing: new Set(),
  presence: new Set(),
  evicted: new Set(),
};

const joinConversationMock = vi.fn(async (id: string) => ({ ok: true as const, conversationId: id }));
const leaveConversationMock = vi.fn(async (id: string) => ({ ok: true as const, conversationId: id }));
const emitTypingStartMock = vi.fn();
const emitTypingStopMock = vi.fn();
const queryPresenceMock = vi.fn(async (ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, (id === USER_B ? 'online' : 'offline') as PresenceStatus])),
);
const subscribePresenceMock = vi.fn();
const unsubscribePresenceMock = vi.fn();

vi.mock('@/components/realtime/realtime-provider', () => ({
  useRealtime: () => ({
    status: 'connected',
    isConnected: true,
    joinConversation: joinConversationMock,
    leaveConversation: leaveConversationMock,
    emitTypingStart: emitTypingStartMock,
    emitTypingStop: emitTypingStopMock,
    queryPresence: queryPresenceMock,
    subscribePresence: subscribePresenceMock,
    unsubscribePresence: unsubscribePresenceMock,
    onMessageNew: (cb: (p: RealtimeMessagePayload) => void) => {
      listeners.messageNew.add(cb);
      return () => listeners.messageNew.delete(cb);
    },
    onMessageUnread: (cb: (p: RealtimeMessageUnreadEvent) => void) => {
      listeners.messageUnread.add(cb);
      return () => listeners.messageUnread.delete(cb);
    },
    onConversationRead: (cb: (p: RealtimeConversationReadEvent) => void) => {
      listeners.conversationRead.add(cb);
      return () => listeners.conversationRead.delete(cb);
    },
    onNotificationNew: () => () => undefined,
    onTypingUpdate: (cb: (p: TypingIndicatorEvent) => void) => {
      listeners.typing.add(cb);
      return () => listeners.typing.delete(cb);
    },
    onPresenceUpdate: (cb: (p: PresenceStatusEvent) => void) => {
      listeners.presence.add(cb);
      return () => listeners.presence.delete(cb);
    },
    onConversationEvicted: (cb: (p: RealtimeEvictEvent) => void) => {
      listeners.evicted.add(cb);
      return () => listeners.evicted.delete(cb);
    },
    onDisconnected: () => () => undefined,
    reconnect: vi.fn(),
  }),
}));

const DM_CONVERSATION: ConversationSummaryDto = {
  id: CONV_DM,
  type: 'DIRECT',
  name: null,
  displayName: 'Bob Builder',
  myRole: 'MEMBER',
  participantCount: 2,
  participants: [
    {
      userId: USER_A,
      name: 'Alice Admin',
      username: 'alice_a',
      image: null,
      role: 'MEMBER',
      joinedAt: '2026-12-02T09:00:00.000Z',
      lastReadAt: '2026-12-02T09:30:00.000Z',
    },
    {
      userId: USER_B,
      name: 'Bob Builder',
      username: 'bob_b',
      image: null,
      role: 'MEMBER',
      joinedAt: '2026-12-02T09:00:00.000Z',
      lastReadAt: '2026-12-02T09:00:00.000Z',
    },
  ],
  otherUser: {
    id: USER_B,
    name: 'Bob Builder',
    username: 'bob_b',
    image: null,
  },
  lastMessage: {
    id: '019501a0-0000-7000-8000-000000000100',
    senderId: null,
    senderDisplayName: 'Deleted User',
    body: 'Old message from deleted account',
    createdAt: '2026-12-02T09:30:00.000Z',
  },
  lastMessageAt: '2026-12-02T09:30:00.000Z',
  unreadCount: 0,
  canSend: true,
  createdAt: '2026-12-02T09:00:00.000Z',
};

const GROUP_CONVERSATION: ConversationSummaryDto = {
  id: CONV_GROUP,
  type: 'GROUP',
  name: 'Core Team',
  displayName: 'Core Team',
  myRole: 'MEMBER',
  participantCount: 2,
  participants: [
    {
      userId: USER_B,
      name: 'Bob Builder',
      username: 'bob_b',
      image: null,
      role: 'ADMIN',
      joinedAt: '2026-12-02T08:00:00.000Z',
      lastReadAt: '2026-12-02T08:00:00.000Z',
    },
    {
      userId: USER_A,
      name: 'Alice Admin',
      username: 'alice_a',
      image: null,
      role: 'MEMBER',
      joinedAt: '2026-12-02T08:05:00.000Z',
      lastReadAt: '2026-12-02T08:05:00.000Z',
    },
  ],
  otherUser: null,
  lastMessage: null,
  lastMessageAt: null,
  unreadCount: 0,
  canSend: true,
  createdAt: '2026-12-02T08:00:00.000Z',
};

const INITIAL_MESSAGES: MessageDto[] = [
  {
    id: '019501a0-0000-7000-8000-000000000100',
    conversationId: CONV_DM,
    senderId: null,
    sender: null,
    senderDisplayName: 'Deleted User',
    body: 'Old message from deleted account',
    createdAt: '2026-12-02T09:30:00.000Z',
  },
];

describe('MessengerView', () => {
  beforeEach(() => {
    listeners.messageNew.clear();
    listeners.messageUnread.clear();
    listeners.conversationRead.clear();
    listeners.typing.clear();
    listeners.presence.clear();
    listeners.evicted.clear();
    notificationSound.resetNotificationSoundHistory();
    vi.clearAllMocks();

    // jsdom does not implement scrollIntoView
    Element.prototype.scrollIntoView = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/read')) {
          return new Response(
            JSON.stringify({
              conversationId: CONV_DM,
              lastReadAt: new Date().toISOString(),
              totalUnreadMessages: 0,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders Deleted User messages, presence dots, live deduplicated messages, typing indicators, and text-only composer (zero file inputs)', async () => {
    const { container } = render(
      <MessengerView
        currentUser={{
          id: USER_A,
          name: 'Alice Admin',
          username: 'alice_a',
          image: null,
        }}
        initialConversations={[DM_CONVERSATION, GROUP_CONVERSATION]}
        initialNextCursor={null}
        initialTotalUnread={0}
        initialSelectedConversationId={CONV_DM}
        initialSelectedMessages={INITIAL_MESSAGES}
        initialSelectedMessagesCursor={null}
      />,
    );

    // Strictly text-only: zero file inputs anywhere in Messenger
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(0);

    // Deleted User sender renders cleanly inside message list
    const messageList = screen.getByTestId('message-list');
    expect(screen.getByTestId('message-sender-019501a0-0000-7000-8000-000000000100').textContent).toBe(
      'Deleted User',
    );
    expect(within(messageList).getByText('Old message from deleted account')).toBeTruthy();

    // Presence query resolves Bob as online
    await waitFor(() => {
      expect(screen.getByTestId('active-chat-presence-dot').getAttribute('data-status')).toBe(
        'online',
      );
    });

    const soundSpy = vi.spyOn(notificationSound, 'playIncomingMessageSound');

    // Live animated wavy typing bubble appears when Bob starts typing
    act(() => {
      for (const cb of listeners.typing) {
        cb({ conversationId: CONV_DM, userId: USER_B, isTyping: true });
      }
    });
    const typingEl = screen.getByTestId('typing-indicator');
    expect(typingEl.querySelectorAll('.messenger-typing-dot')).toHaveLength(3);
    expect(typingEl.textContent).toContain('Bob Builder is typing');

    // No sound played on initial load
    expect(soundSpy).not.toHaveBeenCalled();

    // Incoming live message appears without refresh, plays sound, and deduplicates repeated deliveries
    const livePayload: RealtimeMessagePayload = {
      id: '019501a0-0000-7000-8000-000000000202',
      conversationId: CONV_DM,
      senderId: USER_B,
      senderName: 'Bob Builder',
      senderUsername: 'bob_b',
      senderImage: null,
      body: 'Live hello without refresh!',
      createdAt: '2026-12-02T09:35:00.000Z',
    };

    act(() => {
      for (const cb of listeners.messageNew) {
        cb(livePayload);
        cb(livePayload);
      }
    });

    expect(within(messageList).getAllByText('Live hello without refresh!')).toHaveLength(1);
    expect(screen.queryByTestId('typing-indicator')).toBeNull();
    expect(soundSpy).toHaveBeenCalledWith('019501a0-0000-7000-8000-000000000202');

    // Own sent message does NOT trigger sound; when Bob reads it, Bob's seen avatar appears under it
    soundSpy.mockClear();
    const ownSentId = '019501a0-0000-7000-8000-000000000205';
    act(() => {
      for (const cb of listeners.messageNew) {
        cb({
          id: ownSentId,
          conversationId: CONV_DM,
          senderId: USER_A,
          senderName: 'Alice Admin',
          senderUsername: 'alice_a',
          senderImage: null,
          body: 'Did you see this?',
          createdAt: '2026-12-02T09:36:00.000Z',
        });
      }
    });
    expect(soundSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`seen-avatars-${ownSentId}`)).toBeNull();

    act(() => {
      for (const cb of listeners.conversationRead) {
        cb({
          conversationId: CONV_DM,
          userId: USER_B,
          lastReadAt: '2026-12-02T09:36:05.000Z',
        });
      }
    });
    const seenRow = screen.getByTestId(`seen-avatars-${ownSentId}`);
    expect(within(seenRow).getByTestId('seen-avatar-bob_b')).toBeTruthy();
  });

  it('immediately locks the composer and displays an eviction notice when kicked from a group', async () => {
    render(
      <MessengerView
        currentUser={{
          id: USER_A,
          name: 'Alice Admin',
          username: 'alice_a',
          image: null,
        }}
        initialConversations={[GROUP_CONVERSATION]}
        initialNextCursor={null}
        initialTotalUnread={0}
        initialSelectedConversationId={CONV_GROUP}
        initialSelectedMessages={[]}
        initialSelectedMessagesCursor={null}
      />,
    );

    const input = screen.getByTestId('message-input') as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);

    act(() => {
      for (const cb of listeners.evicted) {
        cb({ conversationId: CONV_GROUP, userId: USER_A, reason: 'removed' });
      }
    });

    expect(screen.getByTestId('eviction-banner').textContent).toContain(
      'You were removed from this group.',
    );
    expect((screen.getByTestId('message-input') as HTMLTextAreaElement).disabled).toBe(true);
  });

  it('supports mobile back button navigation from thread back to conversation list', () => {
    render(
      <MessengerView
        currentUser={{
          id: USER_A,
          name: 'Alice Admin',
          username: 'alice_a',
          image: null,
        }}
        initialConversations={[DM_CONVERSATION]}
        initialNextCursor={null}
        initialTotalUnread={0}
        initialSelectedConversationId={CONV_DM}
        initialSelectedMessages={INITIAL_MESSAGES}
        initialSelectedMessagesCursor={null}
      />,
    );

    const backButton = screen.getByTestId('mobile-back-to-inbox');
    fireEvent.click(backButton);

    expect(screen.getByTestId('conversation-list-pane')).toBeTruthy();
  });
});
