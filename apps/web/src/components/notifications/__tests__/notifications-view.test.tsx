import { type RealtimeNotificationEvent } from '@repo/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationsView } from '@/components/notifications/notifications-view';
import {
  type NotificationItemDto,
  UNREAD_NOTIFICATIONS_EVENT,
  type UnreadNotificationsUpdatedDetail,
} from '@/lib/notification-types';
import {
  recordRealtimeUnreadArrival,
  resetUnreadBadgeStore,
} from '@/lib/unread-badge-store';

const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
}));

let capturedNotificationListener: ((payload: RealtimeNotificationEvent) => void) | null = null;

vi.mock('@/components/realtime/realtime-provider', () => ({
  useRealtime: () => ({
    status: 'connected',
    onNotificationNew: (listener: (payload: RealtimeNotificationEvent) => void) => {
      capturedNotificationListener = listener;
      return () => {
        if (capturedNotificationListener === listener) {
          capturedNotificationListener = null;
        }
      };
    },
  }),
}));

const NOTIF_1: NotificationItemDto = {
  id: '0195b6c1-0000-7000-8000-000000001001',
  type: 'POST_LIKE',
  actor: {
    id: '0195b6c1-0000-7000-8000-000000000102',
    name: 'Bob Builder',
    username: 'bob_builder',
    image: null,
  },
  postId: '0195b6c1-0000-7000-8000-000000002001',
  commentId: null,
  storyId: null,
  conversationId: null,
  postExcerpt: 'My sunny morning post',
  commentExcerpt: null,
  storyExcerpt: null,
  href: '/posts/0195b6c1-0000-7000-8000-000000002001',
  isRead: false,
  readAt: null,
  createdAt: '2026-12-03T01:30:00.000Z',
};

const NOTIF_2: NotificationItemDto = {
  id: '0195b6c1-0000-7000-8000-000000001002',
  type: 'FRIEND_REQUEST',
  actor: {
    id: '0195b6c1-0000-7000-8000-000000000103',
    name: 'Carol Danvers',
    username: 'carol_d',
    image: null,
  },
  postId: null,
  commentId: null,
  storyId: null,
  conversationId: null,
  postExcerpt: null,
  commentExcerpt: null,
  storyExcerpt: null,
  href: '/friends?tab=incoming',
  isRead: true,
  readAt: '2026-12-03T01:31:00.000Z',
  createdAt: '2026-12-03T01:25:00.000Z',
};

describe('NotificationsView', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    capturedNotificationListener = null;
    resetUnreadBadgeStore();
    vi.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('renders notifications with deep-links, prepends live Socket.IO notifications, and syncs unread badge events', () => {
    const badgeCounts: number[] = [];
    const listener = (event: Event) => {
      badgeCounts.push((event as CustomEvent<UnreadNotificationsUpdatedDetail>).detail.count);
    };
    window.addEventListener(UNREAD_NOTIFICATIONS_EVENT, listener);

    render(
      <NotificationsView
        initialItems={[NOTIF_1, NOTIF_2]}
        initialNextCursor={null}
        initialUnreadCount={1}
      />,
    );

    expect(screen.getByTestId('notifications-unread-summary')).toHaveTextContent('1 unread');
    expect(screen.getByText('Bob Builder')).toBeInTheDocument();
    expect(screen.getByText(/liked your post/i)).toBeInTheDocument();
    expect(screen.getByText(/My sunny morning post/)).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links[0]).toHaveAttribute('href', NOTIF_1.href);
    expect(links[1]).toHaveAttribute('href', '/friends?tab=incoming');

    // Emit live incoming notification via Socket.IO hook
    act(() => {
      capturedNotificationListener?.({
        recipientId: '0195b6c1-0000-7000-8000-000000000101',
        unreadCount: 2,
        notification: {
          id: '0195b6c1-0000-7000-8000-000000001003',
          recipientId: '0195b6c1-0000-7000-8000-000000000101',
          actorId: '0195b6c1-0000-7000-8000-000000000104',
          actorName: 'Dana Scully',
          actorUsername: 'dana_scully',
          actorImage: null,
          type: 'NEW_FOLLOWER',
          postId: null,
          commentId: null,
          postExcerpt: null,
          commentExcerpt: null,
          isRead: false,
          createdAt: '2026-12-03T01:36:00.000Z',
        },
      });
    });

    expect(screen.getByText('Dana Scully')).toBeInTheDocument();
    expect(screen.getByText(/started following you/i)).toBeInTheDocument();
    expect(screen.getByTestId('notifications-unread-summary')).toHaveTextContent('2 unread');
    expect(badgeCounts).toContain(2);

    window.removeEventListener(UNREAD_NOTIFICATIONS_EVENT, listener);
  });

  it('marks a single notification as read and updates badge count', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: NOTIF_1.id,
          isRead: true,
          readAt: '2026-12-03T01:40:00.000Z',
          unreadCount: 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    global.fetch = fetchMock;

    render(
      <NotificationsView
        initialItems={[NOTIF_1]}
        initialNextCursor={null}
        initialUnreadCount={1}
      />,
    );

    fireEvent.click(screen.getByTestId(`mark-read-${NOTIF_1.id}`));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/notifications/${NOTIF_1.id}/read`,
        expect.objectContaining({ method: 'PATCH' }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId(`notification-item-${NOTIF_1.id}`)).toHaveAttribute(
        'data-unread',
        'false',
      );
    });
    expect(screen.queryByTestId('notifications-unread-summary')).not.toBeInTheDocument();
    expect(screen.getByTestId('mark-all-read-button')).toBeDisabled();
  });

  it('marks all notifications as read, switches to Unread tab, and supports Load more pagination', async () => {
    const page2Item: NotificationItemDto = {
      ...NOTIF_2,
      id: '0195b6c1-0000-7000-8000-000000001099',
      actor: { ...NOTIF_2.actor, name: 'Older Actor', username: 'older_actor' },
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [page2Item],
            nextCursor: null,
            unreadCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ updatedCount: 1, unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [], nextCursor: null, unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    global.fetch = fetchMock;

    render(
      <NotificationsView
        initialItems={[NOTIF_1]}
        initialNextCursor="cursor-page-2"
        initialUnreadCount={1}
      />,
    );

    fireEvent.click(screen.getByTestId('notifications-load-more'));
    await waitFor(() => {
      expect(screen.getByText('Older Actor')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('mark-all-read-button'));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/notifications/read-all',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    expect(screen.getByTestId('mark-all-read-button')).toBeDisabled();

    fireEvent.click(screen.getByTestId('notifications-tab-unread'));
    await waitFor(() => {
      expect(screen.getByTestId('notifications-empty-state')).toHaveTextContent('All caught up!');
    });
  });

  it('marks unread notification read with keepalive before navigating on primary click and reconciles fresh items after realtime arrival', async () => {
    recordRealtimeUnreadArrival('notifications', { count: 1 });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [NOTIF_1],
            nextCursor: null,
            unreadCount: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: NOTIF_1.id,
            isRead: true,
            readAt: '2026-12-03T01:45:00.000Z',
            unreadCount: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    global.fetch = fetchMock;

    render(
      <NotificationsView
        initialItems={[]}
        initialNextCursor={null}
        initialUnreadCount={0}
      />,
    );

    // Automatically reconciled fresh notification from server without manual reload
    await waitFor(() => {
      expect(screen.getByText('Bob Builder')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/notifications?filter=all'),
      expect.objectContaining({ cache: 'no-store' }),
    );

    // Clicking unread notification awaits PATCH /read (with keepalive) then navigates via router.push
    fireEvent.click(screen.getByRole('link', { name: /Bob Builder/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/notifications/${NOTIF_1.id}/read`,
        expect.objectContaining({ method: 'PATCH', keepalive: true }),
      );
    });
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith(NOTIF_1.href);
    });
  });
});
