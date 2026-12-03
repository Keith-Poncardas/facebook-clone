import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, type AppShellUser } from '@/components/layout/app-shell';
import { DiscoverPeopleWidget } from '@/components/search/discover-people-widget';
import { SearchView } from '@/components/search/search-view';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { type PostDto } from '@/lib/post-types';
import { type DiscoverPersonItem, type SearchUserItem } from '@/lib/search-types';

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefresh = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => '/search',
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    refresh: mockRefresh,
  }),
}));

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    signOut: vi.fn(async () => ({ data: null, error: null })),
  },
}));

const sampleShellUser: AppShellUser = {
  id: '0195b6c1-0000-7000-8000-000000000010',
  name: 'Grace Hopper',
  username: 'grace_hopper',
  image: null,
  themePreference: 'system',
};

const samplePerson: DiscoverPersonItem = {
  user: {
    id: '0195b6c1-0000-7000-8000-000000000020',
    name: 'Ada Lovelace',
    username: 'ada_lovelace',
    image: null,
    bio: 'Computing pioneer',
    createdAt: '2026-12-01T10:00:00.000Z',
  },
  relationship: {
    targetUserId: '0195b6c1-0000-7000-8000-000000000020',
    friendshipStatus: 'NONE',
    isFollowing: false,
    isFollowedBy: false,
  },
};

const samplePublicPost: PostDto = {
  id: '0195b6c1-0000-7000-8000-000000000030',
  author: {
    id: '0195b6c1-0000-7000-8000-000000000020',
    name: 'Ada Lovelace',
    username: 'ada_lovelace',
    image: null,
  },
  content: 'Public announcement about analytical engines',
  visibility: 'PUBLIC',
  isShare: false,
  sharedPostId: null,
  sharedPost: null,
  media: [],
  counts: { likes: 3, comments: 0, shares: 1 },
  viewerHasLiked: false,
  isAuthor: false,
  editedAt: null,
  createdAt: '2026-12-02T07:00:00.000Z',
  updatedAt: '2026-12-02T07:00:00.000Z',
};

describe('P3-S4 Search & Discovery UI Components', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('submits desktop header search form to /search?q=... in AppShell', () => {
    render(
      <ThemeProvider>
        <AppShell user={sampleShellUser} initialDiscoverPeople={[samplePerson]}>
          <div>Content</div>
        </AppShell>
      </ThemeProvider>,
    );

    const searchInput = screen.getByTestId('desktop-header-search-input');
    fireEvent.change(searchInput, { target: { value: '  ada lovelace  ' } });
    fireEvent.submit(searchInput.closest('form')!);

    expect(mockPush).toHaveBeenCalledWith('/search?q=ada%20lovelace');
    expect(screen.getByTestId('discover-widget-item-ada_lovelace')).toBeInTheDocument();
  });

  it('handles inline Add Friend and Follow actions inside DiscoverPeopleWidget', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          relationship: {
            targetUserId: samplePerson.user.id,
            friendshipStatus: 'PENDING_OUTGOING',
            isFollowing: false,
            isFollowedBy: false,
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          relationship: {
            targetUserId: samplePerson.user.id,
            friendshipStatus: 'PENDING_OUTGOING',
            isFollowing: true,
            isFollowedBy: false,
          },
        }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<DiscoverPeopleWidget initialItems={[samplePerson]} />);

    fireEvent.click(screen.getByTestId('discover-widget-add-friend-ada_lovelace'));
    await waitFor(() => {
      expect(screen.getByTestId('discover-widget-cancel-request-ada_lovelace')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('discover-widget-follow-toggle-ada_lovelace'));
    await waitFor(() => {
      expect(screen.getByTestId('discover-widget-follow-toggle-ada_lovelace')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
  });

  it('switches between Discover People, User Search, and Public Post Search tabs with cursor Load More', async () => {
    const userItem: SearchUserItem = samplePerson;
    const secondUser: SearchUserItem = {
      user: {
        id: '0195b6c1-0000-7000-8000-000000000021',
        name: 'Alan Turing',
        username: 'alan_turing',
        image: null,
        bio: 'Mathematician',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
      relationship: {
        targetUserId: '0195b6c1-0000-7000-8000-000000000021',
        friendshipStatus: 'NONE',
        isFollowing: false,
        isFollowedBy: false,
      },
    };

    const fetchMock = vi
      .fn()
      // 1. Initial search on Users tab
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tab: 'users',
          query: 'ada',
          items: [userItem],
          nextCursor: 'cursor-page-2',
        }),
      })
      // 2. Load more people on Users tab
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tab: 'users',
          query: 'ada',
          items: [secondUser],
          nextCursor: null,
        }),
      })
      // 3. Switch to Posts tab
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tab: 'posts',
          query: 'ada',
          items: [samplePublicPost],
          nextCursor: null,
        }),
      });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <SearchView
        initialQuery=""
        initialTab="users"
        initialUsers={[]}
        initialUsersNextCursor={null}
        initialPosts={[]}
        initialPostsNextCursor={null}
        initialDiscover={[samplePerson]}
        initialDiscoverNextCursor={null}
        initialDiscoverLoaded={true}
      />,
    );

    // Initially renders Discover People section
    expect(screen.getByTestId('discover-people-section')).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();

    // Submit search query
    fireEvent.change(screen.getByTestId('search-page-input'), { target: { value: 'ada' } });
    fireEvent.click(screen.getByTestId('search-page-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('search-users-results')).toBeInTheDocument();
    });
    expect(mockReplace).toHaveBeenCalledWith('/search?q=ada', { scroll: false });

    // Load more users
    fireEvent.click(screen.getByRole('button', { name: 'Load more people' }));
    await waitFor(() => {
      expect(screen.getByText('Alan Turing')).toBeInTheDocument();
    });

    // Switch to Public Posts tab
    fireEvent.click(screen.getByTestId('search-tab-posts'));
    await waitFor(() => {
      expect(screen.getByTestId('search-posts-results')).toBeInTheDocument();
    });
    expect(
      screen.getByText('Public announcement about analytical engines'),
    ).toBeInTheDocument();
    expect(mockReplace).toHaveBeenCalledWith('/search?q=ada&tab=posts', { scroll: false });
  });
});
