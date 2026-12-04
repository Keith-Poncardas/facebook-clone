import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, type AppShellUser } from '@/components/layout/app-shell';
import { PRIMARY_NAV_ITEMS, SECONDARY_NAV_ITEMS } from '@/components/layout/nav-items';
import { ThemeProvider } from '@/components/theme/theme-provider';
import { dispatchUnreadNotificationsUpdated } from '@/lib/notification-types';
import {
  recordOptimisticUnreadCount,
  resetUnreadBadgeStore,
} from '@/lib/unread-badge-store';

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockRefresh = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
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

const sampleUser: AppShellUser = {
  id: '0195b6c1-0000-7000-8000-000000000010',
  name: 'Grace Hopper',
  username: 'grace_hopper',
  image: null,
  themePreference: 'system',
};

describe('AppShell', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = 'sb_theme=; Path=/; Max-Age=0';
    resetUnreadBadgeStore();
    vi.clearAllMocks();
  });

  it('renders semantic landmarks, skip-to-content link, active Feed indicator, badges, and omits private email', () => {
    const { container } = render(
      <ThemeProvider>
        <AppShell
          user={sampleUser}
          unreadMessagesCount={4}
          unreadNotificationsCount={128}
        >
          <div>Feed Body Content</div>
        </AppShell>
      </ThemeProvider>,
    );

    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute(
      'href',
      '#main-content',
    );
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByText('Feed Body Content')).toBeInTheDocument();

    expect(screen.getByTestId('desktop-navbar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-topbar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-bottom-nav')).toBeInTheDocument();
    expect(screen.getByTestId('left-sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('right-sidebar')).toBeInTheDocument();

    // Primary nav marks Feed (/) as current page and caps unread notifications at 99+
    const primaryNav = screen.getByRole('navigation', { name: 'Primary navigation' });
    const feedLink = within(primaryNav).getByRole('link', { name: 'Feed' });
    expect(feedLink).toHaveAttribute('href', '/');
    expect(feedLink).toHaveAttribute('aria-current', 'page');
    expect(within(screen.getByTestId('desktop-navbar')).getByRole('link', { name: 'SocialBook' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(within(screen.getByTestId('mobile-topbar')).getByRole('link', { name: 'SocialBook' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(screen.getByTestId('desktop-badge-messages')).toHaveTextContent('4');
    expect(screen.getByTestId('desktop-badge-notifications')).toHaveTextContent('99+');
    expect(screen.getByTestId('mobile-badge-messages')).toHaveTextContent('4');
    expect(screen.getByTestId('mobile-badge-notifications')).toHaveTextContent('99+');

    // Privacy check: no email string exists in rendered shell DOM
    expect(container.textContent).not.toContain('@example.com');
  });

  it('opens and closes the mobile slide-out menu drawer with profile summary, theme controls, and sign out', () => {
    render(
      <ThemeProvider>
        <AppShell user={sampleUser}>
          <div>Main Feed</div>
        </AppShell>
      </ThemeProvider>,
    );

    const mobileBottomNav = screen.getByTestId('mobile-bottom-nav');
    fireEvent.click(within(mobileBottomNav).getByRole('button', { name: 'Menu' }));

    const drawer = screen.getByTestId('mobile-menu-drawer');
    expect(drawer).toBeInTheDocument();
    expect(within(drawer).getByText('Grace Hopper')).toBeInTheDocument();
    expect(within(drawer).getByText('@grace_hopper')).toBeInTheDocument();
    expect(within(drawer).getByRole('group', { name: 'Theme preference' })).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: /sign out/i })).toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('mobile-menu-drawer')).not.toBeInTheDocument();
  });

  it('syncs desktop and mobile notification badges live via UNREAD_NOTIFICATIONS_EVENT', () => {
    render(
      <ThemeProvider>
        <AppShell user={sampleUser} unreadNotificationsCount={2}>
          <div>Main Feed</div>
        </AppShell>
      </ThemeProvider>,
    );

    expect(screen.getByTestId('desktop-badge-notifications')).toHaveTextContent('2');
    expect(screen.getByTestId('mobile-badge-notifications')).toHaveTextContent('2');

    act(() => {
      dispatchUnreadNotificationsUpdated(5);
    });

    expect(screen.getByTestId('desktop-badge-notifications')).toHaveTextContent('5');
    expect(screen.getByTestId('mobile-badge-notifications')).toHaveTextContent('5');

    act(() => {
      dispatchUnreadNotificationsUpdated(0);
    });

    expect(screen.queryByTestId('desktop-badge-notifications')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-badge-notifications')).not.toBeInTheDocument();
  });

  it('disables prefetch on all dynamic nav items and preserves optimistic zero badge across route remounts', () => {
    for (const item of [...PRIMARY_NAV_ITEMS, ...SECONDARY_NAV_ITEMS]) {
      expect(item.prefetch).toBe(false);
    }

    recordOptimisticUnreadCount('notifications', 0, { userId: sampleUser.id });
    recordOptimisticUnreadCount('messages', 0, { userId: sampleUser.id });

    render(
      <ThemeProvider>
        <AppShell
          user={sampleUser}
          unreadMessagesCount={2}
          unreadNotificationsCount={1}
        >
          <div>Post Detail</div>
        </AppShell>
      </ThemeProvider>,
    );

    expect(screen.queryByTestId('desktop-badge-notifications')).not.toBeInTheDocument();
    expect(screen.queryByTestId('desktop-badge-messages')).not.toBeInTheDocument();
  });
});
