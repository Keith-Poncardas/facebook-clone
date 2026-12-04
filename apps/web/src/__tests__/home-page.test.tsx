import { type ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOINDEX_ROBOTS } from '@/lib/seo';

const {
  permanentRedirectMock,
  requirePageSessionMock,
  listNewsfeedPostsMock,
  listStoryFeedMock,
  listDiscoverPeopleMock,
  getUnreadMessagesCountMock,
  getServerUnreadNotificationsCountMock,
} = vi.hoisted(() => ({
  permanentRedirectMock: vi.fn((url: string): never => {
    throw new Error(`NEXT_PERMANENT_REDIRECT:${url}`);
  }),
  requirePageSessionMock: vi.fn(),
  listNewsfeedPostsMock: vi.fn(),
  listStoryFeedMock: vi.fn(),
  listDiscoverPeopleMock: vi.fn(),
  getUnreadMessagesCountMock: vi.fn(),
  getServerUnreadNotificationsCountMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  permanentRedirect: (url: string) => permanentRedirectMock(url),
}));

vi.mock('@repo/db', () => ({
  getDb: () => ({}),
}));

vi.mock('@/lib/auth-guards', () => ({
  requirePageSession: (...args: unknown[]) => requirePageSessionMock(...args),
}));

vi.mock('@/lib/posts', () => ({
  listNewsfeedPosts: (...args: unknown[]) => listNewsfeedPostsMock(...args),
}));

vi.mock('@/lib/stories', () => ({
  listStoryFeed: (...args: unknown[]) => listStoryFeedMock(...args),
}));

vi.mock('@/lib/search', () => ({
  listDiscoverPeople: (...args: unknown[]) => listDiscoverPeopleMock(...args),
}));

vi.mock('@/lib/messaging', () => ({
  getUnreadMessagesCount: (...args: unknown[]) => getUnreadMessagesCountMock(...args),
}));

vi.mock('@/lib/notifications', () => ({
  getServerUnreadNotificationsCount: (...args: unknown[]) =>
    getServerUnreadNotificationsCountMock(...args),
}));

vi.mock('@/components/layout/app-shell', () => ({
  AppShell: ({
    children,
    unreadMessagesCount,
    unreadNotificationsCount,
  }: {
    children: ReactNode;
    unreadMessagesCount?: number;
    unreadNotificationsCount?: number;
  }) => (
    <div
      data-testid="mock-app-shell"
      data-unread-messages={unreadMessagesCount}
      data-unread-notifications={unreadNotificationsCount}
    >
      {children}
    </div>
  ),
}));

vi.mock('@/components/posts/newsfeed-view', () => ({
  NewsfeedView: ({ user }: { user: { username: string } }) => (
    <div data-testid="mock-newsfeed-view">Newsfeed for @{user.username}</div>
  ),
}));

import LegacyFeedRedirectPage, { metadata as feedRedirectMetadata } from '@/app/feed/page';
import HomePage, { metadata as homeMetadata } from '@/app/page';

describe('Root Newsfeed page (/) and legacy /feed redirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exports noindex, nofollow metadata without Open Graph/Twitter cards on / and /feed', () => {
    expect(homeMetadata.robots).toEqual(NOINDEX_ROBOTS);
    expect(homeMetadata.openGraph).toBeNull();
    expect(homeMetadata.twitter).toBeNull();

    expect(feedRedirectMetadata.robots).toEqual(NOINDEX_ROBOTS);
    expect(feedRedirectMetadata.openGraph).toBeNull();
    expect(feedRedirectMetadata.twitter).toBeNull();
  });

  it('guards / via requirePageSession("/") and does not load feed data when unauthenticated', async () => {
    requirePageSessionMock.mockRejectedValueOnce(new Error('NEXT_REDIRECT:/auth/sign-in'));

    await expect(HomePage()).rejects.toThrow('NEXT_REDIRECT:/auth/sign-in');
    expect(requirePageSessionMock).toHaveBeenCalledWith('/');
    expect(listNewsfeedPostsMock).not.toHaveBeenCalled();
    expect(listStoryFeedMock).not.toHaveBeenCalled();
  });

  it('renders the Newsfeed inside AppShell directly on / when authenticated (no dev landing UI)', async () => {
    requirePageSessionMock.mockResolvedValueOnce({
      session: {
        id: 'sess-1',
        userId: 'user-1',
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 3600_000),
      },
      user: {
        id: 'user-1',
        name: 'Alice Wonder',
        email: 'alice@example.com',
        username: 'alice_wonder',
        image: null,
        bio: null,
        themePreference: 'system',
      },
    });
    listNewsfeedPostsMock.mockResolvedValueOnce({ items: [], nextCursor: null });
    listStoryFeedMock.mockResolvedValueOnce({ ownGroup: null, groups: [] });
    listDiscoverPeopleMock.mockResolvedValueOnce({ items: [], nextCursor: null });
    getUnreadMessagesCountMock.mockResolvedValueOnce(2);
    getServerUnreadNotificationsCountMock.mockResolvedValueOnce(5);

    const element = await HomePage();
    render(element);

    expect(requirePageSessionMock).toHaveBeenCalledWith('/');
    expect(screen.getByTestId('mock-app-shell')).toHaveAttribute('data-unread-messages', '2');
    expect(screen.getByTestId('mock-app-shell')).toHaveAttribute('data-unread-notifications', '5');
    expect(screen.getByTestId('mock-newsfeed-view')).toHaveTextContent('Newsfeed for @alice_wonder');
    expect(screen.queryByRole('link', { name: /check api health/i })).not.toBeInTheDocument();
  });

  it('permanently redirects legacy /feed visits to /', () => {
    expect(() => LegacyFeedRedirectPage()).toThrow('NEXT_PERMANENT_REDIRECT:/');
    expect(permanentRedirectMock).toHaveBeenCalledWith('/');
  });
});
