'use client';

import * as React from 'react';
import { APP_NAME, LIMITS, type ThemePreference } from '@repo/shared';
import {
  Bell,
  Compass,
  Home,
  LogOut,
  Menu,
  MessageCircle,
  Search,
  Settings,
  User,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useRouter } from 'nextjs-toploader/app';
import { SignOutButton } from '@/components/auth/sign-out-button';
import {
  type ContactPerson,
  ContactsWidget,
} from '@/components/messaging/contacts-widget';
import { RealtimeProvider, useRealtime } from '@/components/realtime/realtime-provider';
import { DiscoverPeopleWidget } from '@/components/search/discover-people-widget';
import { ThemeAccountSync } from '@/components/theme/theme-provider';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { authClient } from '@/lib/auth-client';
import { getUserInitials } from '@/lib/initials';
import {
  MESSENGER_MOBILE_THREAD_EVENT,
  type MessengerMobileThreadDetail,
  UNREAD_MESSAGES_EVENT,
  type UnreadMessagesUpdatedDetail,
} from '@/lib/messaging-types';
import {
  playIncomingMessageSound,
  playIncomingNotificationSound,
  primeNotificationAudio,
} from '@/lib/notification-sound';
import {
  UNREAD_NOTIFICATIONS_EVENT,
  type UnreadNotificationsUpdatedDetail,
} from '@/lib/notification-types';
import {
  recordAuthoritativeUnreadCount,
  recordRealtimeUnreadArrival,
  resetUnreadBadgeStore,
  resolveInitialUnreadBadgeCount,
  setUnreadBadgeStoreUser,
} from '@/lib/unread-badge-store';
import { type DiscoverPersonItem } from '@/lib/search-types';
import { cn } from '@/lib/utils';
import {
  formatBadgeCount,
  isNavItemActive,
  type NavIconKey,
  PRIMARY_NAV_ITEMS,
  SECONDARY_NAV_ITEMS,
  type ShellNavItem,
} from './nav-items';

/**
 * Intentionally excludes private account fields (such as email) so client shell
 * components never serialize or expose private metadata.
 */
export interface AppShellUser {
  id: string;
  name: string;
  username: string;
  image: string | null;
  themePreference: ThemePreference;
}

export interface AppShellProps {
  user: AppShellUser;
  children: React.ReactNode;
  leftSidebar?: React.ReactNode;
  rightSidebar?: React.ReactNode;
  initialDiscoverPeople?: DiscoverPersonItem[];
  initialContacts?: ContactPerson[];
  unreadMessagesCount?: number;
  unreadNotificationsCount?: number;
  layoutVariant?: 'default' | 'wide' | 'messenger';
  mobileFlush?: boolean;
  initialMobileThreadOpen?: boolean;
  realtimeUrl?: string | null;
}

const NAV_ICONS: Record<NavIconKey, React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>> = {
  feed: Home,
  friends: Users,
  messages: MessageCircle,
  notifications: Bell,
  search: Compass,
  settings: Settings,
};

function getItemBadge(
  item: ShellNavItem,
  unreadMessagesCount?: number,
  unreadNotificationsCount?: number,
): string | null {
  if (item.badgeKey === 'messages') {
    return formatBadgeCount(unreadMessagesCount);
  }
  if (item.badgeKey === 'notifications') {
    return formatBadgeCount(unreadNotificationsCount);
  }
  return null;
}

export function AppShell(props: AppShellProps) {
  return (
    <RealtimeProvider userId={props.user.id} realtimeUrl={props.realtimeUrl}>
      <AppShellInner {...props} />
    </RealtimeProvider>
  );
}

function AppShellInner({
  user,
  children,
  leftSidebar,
  rightSidebar,
  initialDiscoverPeople,
  initialContacts,
  unreadMessagesCount = 0,
  unreadNotificationsCount = 0,
  layoutVariant = 'default',
  mobileFlush = false,
  initialMobileThreadOpen = false,
}: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { status: realtimeStatus, onMessageUnread, onNotificationNew, onConversationRead } =
    useRealtime();
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [signingOut, setSigningOut] = React.useState(false);
  const [headerSearchQuery, setHeaderSearchQuery] = React.useState('');
  const [mobileThreadOpen, setMobileThreadOpen] = React.useState(initialMobileThreadOpen);
  const [unreadBadgeState, setUnreadBadgeState] = React.useState<{ base: number; count: number }>(
    () => {
      const resolved = resolveInitialUnreadBadgeCount('messages', user.id, unreadMessagesCount);
      return {
        base: unreadMessagesCount,
        count: resolved,
      };
    },
  );
  const [notifBadgeState, setNotifBadgeState] = React.useState<{ base: number; count: number }>(
    () => {
      const resolved = resolveInitialUnreadBadgeCount(
        'notifications',
        user.id,
        unreadNotificationsCount,
      );
      return {
        base: unreadNotificationsCount,
        count: resolved,
      };
    },
  );
  const sawRealtimeDropRef = React.useRef(false);

  React.useEffect(() => {
    setUnreadBadgeStoreUser(user.id);
  }, [user.id]);

  const liveUnreadMessagesCount =
    unreadBadgeState.base === unreadMessagesCount
      ? unreadBadgeState.count
      : resolveInitialUnreadBadgeCount('messages', user.id, unreadMessagesCount);
  const liveUnreadNotificationsCount =
    notifBadgeState.base === unreadNotificationsCount
      ? notifBadgeState.count
      : resolveInitialUnreadBadgeCount('notifications', user.id, unreadNotificationsCount);

  const refreshLiveUnreadCounts = React.useCallback(async () => {
    try {
      const [notifRes, msgRes] = await Promise.all([
        fetch('/api/notifications/unread-count', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }),
        fetch('/api/conversations/unread-count', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }),
      ]);

      if (notifRes.ok) {
        const notifData = (await notifRes.json().catch(() => null)) as {
          unreadCount?: unknown;
        } | null;
        if (typeof notifData?.unreadCount === 'number' && Number.isFinite(notifData.unreadCount)) {
          const nextNotif = Math.max(0, Math.floor(notifData.unreadCount));
          recordAuthoritativeUnreadCount('notifications', nextNotif, { userId: user.id });
          setNotifBadgeState({ base: unreadNotificationsCount, count: nextNotif });
        }
      }

      if (msgRes.ok) {
        const msgData = (await msgRes.json().catch(() => null)) as {
          unreadMessagesCount?: unknown;
        } | null;
        if (
          typeof msgData?.unreadMessagesCount === 'number' &&
          Number.isFinite(msgData.unreadMessagesCount)
        ) {
          const nextMsg = Math.max(0, Math.floor(msgData.unreadMessagesCount));
          recordAuthoritativeUnreadCount('messages', nextMsg, { userId: user.id });
          setUnreadBadgeState({ base: unreadMessagesCount, count: nextMsg });
        }
      }
    } catch {
      // ignore transient network errors on background badge revalidation
    }
  }, [unreadMessagesCount, unreadNotificationsCount, user.id]);

  React.useEffect(() => {
    primeNotificationAudio();

    const offUnread = onMessageUnread((event) => {
      if (event.senderId === user.id) {
        return;
      }
      playIncomingMessageSound(event.messageId);
      // When already on `/messages`, MessengerView owns exact unread badge syncing.
      if (pathname === '/messages' || pathname?.startsWith('/messages/')) {
        recordRealtimeUnreadArrival('messages', { userId: user.id });
        return;
      }
      setUnreadBadgeState((prev) => {
        const current = prev.base === unreadMessagesCount ? prev.count : unreadMessagesCount;
        const nextCount = current + 1;
        recordRealtimeUnreadArrival('messages', { userId: user.id, count: nextCount });
        return { base: unreadMessagesCount, count: nextCount };
      });
    });

    const offConversationRead = onConversationRead((event) => {
      if (event.userId !== user.id) {
        return;
      }
      if (pathname === '/messages' || pathname?.startsWith('/messages/')) {
        return;
      }
      // Sync message badge across tabs or after fast navigation away from `/messages`.
      void fetch('/api/conversations/unread-count', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { unreadMessagesCount?: unknown } | null) => {
          if (
            typeof data?.unreadMessagesCount === 'number' &&
            Number.isFinite(data.unreadMessagesCount)
          ) {
            const nextMsg = Math.max(0, Math.floor(data.unreadMessagesCount));
            recordAuthoritativeUnreadCount('messages', nextMsg, { userId: user.id });
            setUnreadBadgeState({ base: unreadMessagesCount, count: nextMsg });
          }
        })
        .catch(() => undefined);
    });

    const offNotification = onNotificationNew((event) => {
      playIncomingNotificationSound(event.notification.id);
      setNotifBadgeState((prev) => {
        const current =
          prev.base === unreadNotificationsCount ? prev.count : unreadNotificationsCount;
        const nextCount =
          typeof event.unreadCount === 'number' && Number.isFinite(event.unreadCount)
            ? Math.max(0, Math.floor(event.unreadCount))
            : current + 1;
        recordRealtimeUnreadArrival('notifications', { userId: user.id, count: nextCount });
        return { base: unreadNotificationsCount, count: nextCount };
      });
    });

    const handleUnreadSync = (event: Event) => {
      const custom = event as CustomEvent<UnreadMessagesUpdatedDetail>;
      if (typeof custom.detail?.count === 'number' && Number.isFinite(custom.detail.count)) {
        const nextCount = Math.max(0, Math.floor(custom.detail.count));
        recordAuthoritativeUnreadCount('messages', nextCount, { userId: user.id });
        setUnreadBadgeState({
          base: unreadMessagesCount,
          count: nextCount,
        });
      }
    };

    const handleNotifUnreadSync = (event: Event) => {
      const custom = event as CustomEvent<UnreadNotificationsUpdatedDetail>;
      if (typeof custom.detail?.count === 'number' && Number.isFinite(custom.detail.count)) {
        const nextCount = Math.max(0, Math.floor(custom.detail.count));
        recordAuthoritativeUnreadCount('notifications', nextCount, { userId: user.id });
        setNotifBadgeState({
          base: unreadNotificationsCount,
          count: nextCount,
        });
      }
    };

    const handleMobileThreadToggle = (event: Event) => {
      const custom = event as CustomEvent<MessengerMobileThreadDetail>;
      if (typeof custom.detail?.open === 'boolean') {
        setMobileThreadOpen(custom.detail.open);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshLiveUnreadCounts();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void refreshLiveUnreadCounts();
      }
    };

    window.addEventListener(UNREAD_MESSAGES_EVENT, handleUnreadSync);
    window.addEventListener(UNREAD_NOTIFICATIONS_EVENT, handleNotifUnreadSync);
    window.addEventListener(MESSENGER_MOBILE_THREAD_EVENT, handleMobileThreadToggle);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      offUnread();
      offConversationRead();
      offNotification();
      window.removeEventListener(UNREAD_MESSAGES_EVENT, handleUnreadSync);
      window.removeEventListener(UNREAD_NOTIFICATIONS_EVENT, handleNotifUnreadSync);
      window.removeEventListener(MESSENGER_MOBILE_THREAD_EVENT, handleMobileThreadToggle);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [
    onConversationRead,
    onMessageUnread,
    onNotificationNew,
    pathname,
    refreshLiveUnreadCounts,
    unreadMessagesCount,
    unreadNotificationsCount,
    user.id,
  ]);

  // Revalidate unread badge counts after a Socket.IO drop/reconnect.
  React.useEffect(() => {
    if (realtimeStatus === 'reconnecting' || realtimeStatus === 'disconnected') {
      sawRealtimeDropRef.current = true;
      return;
    }
    if (realtimeStatus === 'connected' && sawRealtimeDropRef.current) {
      sawRealtimeDropRef.current = false;
      void refreshLiveUnreadCounts();
    }
  }, [realtimeStatus, refreshLiveUnreadCounts]);

  const initials = getUserInitials(user.name, user.username);
  const profileHref = `/u/${encodeURIComponent(user.username)}`;
  const isProfileActive = isNavItemActive(pathname, profileHref);
  const isMessengerLayout = layoutVariant === 'messenger';
  const isWideLayout = layoutVariant === 'wide' || isMessengerLayout;
  const hideMobileChrome = isMessengerLayout && mobileThreadOpen;

  function handleHeaderSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = headerSearchQuery.trim();
    if (trimmed.length > 0) {
      router.push(`/search?q=${encodeURIComponent(trimmed)}`);
    } else {
      router.push('/search');
    }
  }

  async function handleDropdownSignOut() {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    resetUnreadBadgeStore();
    try {
      await authClient.signOut();
    } finally {
      router.replace('/auth/sign-in');
      router.refresh();
    }
  }

  return (
    <div
      className={cn(
        'flex flex-col bg-background text-foreground',
        isMessengerLayout
          ? 'relative h-dvh overflow-hidden overscroll-none'
          : 'min-h-screen overflow-x-clip',
      )}
    >
      <ThemeAccountSync accountTheme={user.themePreference} />

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-md"
      >
        Skip to main content
      </a>

      {/* Desktop / Tablet Sticky Top Navbar (>= 768px) */}
      <header
        data-testid="desktop-navbar"
        className="sticky top-0 z-40 hidden h-14 shrink-0 border-b border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85 md:block"
      >
        <div className="mx-auto grid h-full w-full max-w-[1440px] grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
          {/* Left Zone: Brand + Search entry */}
          <div className="flex min-w-0 items-center gap-2.5">
            <Link
              href="/"
              prefetch={false}
              className="inline-flex shrink-0 items-center gap-2 rounded-md px-1 py-1 font-bold tracking-tight text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground">
                <Users className="size-4" aria-hidden="true" />
              </span>
              <span className="hidden text-lg lg:inline">{APP_NAME}</span>
            </Link>

            <form
              role="search"
              onSubmit={handleHeaderSearchSubmit}
              className="relative flex max-w-60 flex-1 items-center"
            >
              <Search
                className="pointer-events-none absolute left-3 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={headerSearchQuery}
                onChange={(event) => setHeaderSearchQuery(event.target.value)}
                maxLength={LIMITS.SEARCH_QUERY_MAX_LENGTH}
                aria-label={`Search ${APP_NAME}`}
                placeholder={`Search ${APP_NAME}`}
                data-testid="desktop-header-search-input"
                className="h-9 w-full rounded-full border border-input bg-secondary/70 pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground transition-colors focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
              />
            </form>
          </div>

          {/* Center Zone: Facebook-style Icon-Only Primary Navigation Tabs */}
          <nav aria-label="Primary navigation" className="flex h-full items-center gap-1.5">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = NAV_ICONS[item.id];
              const active = isNavItemActive(pathname, item.href);
              const badge = getItemBadge(item, liveUnreadMessagesCount, liveUnreadNotificationsCount);

              return (
                <Link
                  key={item.id}
                  href={item.href}
                  prefetch={item.prefetch}
                  title={badge ? `${item.label} (${badge} unread)` : item.label}
                  aria-current={active ? 'page' : undefined}
                  aria-label={badge ? `${item.label} (${badge} unread)` : item.label}
                  className={cn(
                    'group relative inline-flex h-full w-16 items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:w-24 xl:w-28',
                    active
                      ? 'text-primary after:absolute after:inset-x-1 after:bottom-0 after:h-[3px] after:rounded-t-full after:bg-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex h-11 w-full items-center justify-center rounded-lg transition-colors',
                      !active && 'group-hover:bg-accent/70',
                    )}
                  >
                    <span className="relative inline-flex">
                      <Icon className="size-6" aria-hidden={true} />
                      {badge ? (
                        <span
                          data-testid={`desktop-badge-${item.id}`}
                          className="absolute -right-2 -top-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none text-destructive-foreground ring-2 ring-card"
                        >
                          {badge}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className="sr-only">{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Zone: Theme Toggle + Account Dropdown */}
          <div className="flex items-center justify-end gap-2">
            <ThemeToggle align="end" />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Account menu"
                  className="h-10 gap-2 rounded-full pl-1 pr-2.5"
                >
                  <Avatar className="size-8">
                    {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                    <AvatarFallback>{initials}</AvatarFallback>
                  </Avatar>
                  <span className="hidden max-w-28 truncate text-sm font-medium xl:inline">
                    {user.name}
                  </span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="font-normal">
                  <div className="flex flex-col space-y-0.5">
                    <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">@{user.username}</p>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                  <Link href={profileHref} prefetch={false}>
                    <User className="size-4" aria-hidden="true" />
                    <span>Profile</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link href="/settings" prefetch={false}>
                    <Settings className="size-4" aria-hidden="true" />
                    <span>Settings</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={signingOut}
                  onSelect={(event) => {
                    event.preventDefault();
                    void handleDropdownSignOut();
                  }}
                >
                  <LogOut className="size-4" aria-hidden="true" />
                  <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Mobile Sticky Top Header (< 768px, hidden inside full-screen mobile chat thread) */}
      {!hideMobileChrome ? (
        <header
          data-testid="mobile-topbar"
          className="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between border-b border-border bg-card/95 px-2 backdrop-blur supports-[backdrop-filter]:bg-card/85 md:hidden"
        >
          <Link
            href="/"
            prefetch={false}
            className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 font-bold tracking-tight text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Users className="size-4" aria-hidden="true" />
            </span>
            <span className="truncate text-lg">{APP_NAME}</span>
          </Link>

          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              asChild
              variant="ghost"
              size="icon"
              className="size-11 rounded-full"
            >
              <Link href="/search" prefetch={false} aria-label={`Search ${APP_NAME}`}>
                <Search className="size-5" aria-hidden="true" />
              </Link>
            </Button>

            <ThemeToggle align="end" />

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 rounded-full"
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              <Menu className="size-5" aria-hidden="true" />
            </Button>
          </div>
        </header>
      ) : null}

      {/* Responsive Body Container: Navbar-aligned full-height Messenger OR standard 1/2/3-col shell */}
      {isMessengerLayout ? (
        <main
          id="main-content"
          className={cn(
            'min-h-0 w-full flex-1 overflow-hidden md:mx-auto md:max-w-[1440px] md:px-4',
            !hideMobileChrome && 'pb-[calc(4rem+env(safe-area-inset-bottom))] md:pb-0',
          )}
        >
          {children}
        </main>
      ) : (
        <div
          className={cn(
            'mx-auto w-full max-w-[1440px] flex-1 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:items-start lg:gap-6',
            mobileFlush
              ? 'flex flex-col px-0 py-0 md:px-4 md:py-4'
              : 'px-3 py-4 sm:px-4',
            !isWideLayout && 'xl:grid-cols-[260px_minmax(0,1fr)_288px]',
          )}
        >
          {/* Left Sticky Sidebar (lg+) */}
          <aside
            aria-label="Primary sidebar"
            data-testid="left-sidebar"
            className="sticky top-[4.5rem] hidden min-w-0 space-y-4 lg:block"
          >
            {leftSidebar ?? (
              <>
                <Link
                  href={profileHref}
                  prefetch={false}
                  aria-current={isProfileActive ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-xl border border-transparent p-2.5 transition-colors hover:bg-card hover:shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isProfileActive && 'border-border bg-card shadow-xs',
                  )}
                >
                  <Avatar className="size-10">
                    {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                    <AvatarFallback>{initials}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">@{user.username}</p>
                  </div>
                </Link>

                <nav aria-label="Sidebar navigation" className="space-y-1">
                  {[...PRIMARY_NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((item) => {
                    const Icon = NAV_ICONS[item.id];
                    const active = isNavItemActive(pathname, item.href);
                    const badge = getItemBadge(item, liveUnreadMessagesCount, liveUnreadNotificationsCount);

                    return (
                      <Link
                        key={item.id}
                        href={item.href}
                        prefetch={item.prefetch}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          active
                            ? 'bg-primary/10 text-primary'
                            : 'text-foreground/85 hover:bg-card hover:text-foreground',
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <Icon className="size-5 shrink-0" aria-hidden={true} />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {badge ? (
                          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold text-destructive-foreground">
                            {badge}
                          </span>
                        ) : null}
                      </Link>
                    );
                  })}
                </nav>
              </>
            )}
          </aside>

          {/* Center Main Content Column */}
          <main
            id="main-content"
            className={cn(
              'mx-auto w-full min-w-0',
              mobileFlush
                ? 'flex flex-1 flex-col pb-[calc(4rem+env(safe-area-inset-bottom))] md:block md:pb-6'
                : 'pb-20 md:pb-6',
              !isWideLayout && (mobileFlush ? 'md:max-w-2xl' : 'max-w-2xl'),
            )}
          >
            {children}
          </main>

          {/* Right Sticky Sidebar (xl+, omitted in wide Messenger layout) */}
          {!isWideLayout ? (
            <aside
              aria-label="Secondary sidebar"
              data-testid="right-sidebar"
              className="sticky top-[4.5rem] hidden min-w-0 space-y-4 xl:block"
            >
              {rightSidebar ?? (
                <>
                  <DiscoverPeopleWidget initialItems={initialDiscoverPeople} />

                  <ContactsWidget initialContacts={initialContacts} />
                </>
              )}
            </aside>
          ) : null}
        </div>
      )}

      {/* Mobile Fixed Bottom Navigation Bar (< 768px, hidden inside full-screen mobile chat thread) */}
      {!hideMobileChrome ? (
        <nav
          aria-label="Mobile navigation"
          data-testid="mobile-bottom-nav"
          className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85 pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          <div className="grid h-16 grid-cols-5 items-center px-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = NAV_ICONS[item.id];
              const active = isNavItemActive(pathname, item.href);
              const badge = getItemBadge(item, liveUnreadMessagesCount, liveUnreadNotificationsCount);

              return (
                <Link
                  key={item.id}
                  href={item.href}
                  prefetch={item.prefetch}
                  aria-current={active ? 'page' : undefined}
                  aria-label={badge ? `${item.label} (${badge} unread)` : item.label}
                  className={cn(
                    'flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span className="relative inline-flex">
                    <Icon className="size-5" aria-hidden={true} />
                    {badge ? (
                      <span
                        data-testid={`mobile-badge-${item.id}`}
                        className="absolute -right-2.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
                      >
                        {badge}
                      </span>
                    ) : null}
                  </span>
                  <span className="max-w-full truncate">{item.label}</span>
                </Link>
              );
            })}

            <button
              type="button"
              aria-label="Menu"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
              className="flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Menu className="size-5" aria-hidden="true" />
              <span className="max-w-full truncate">Menu</span>
            </button>
          </div>
        </nav>
      ) : null}

      {/* Mobile Slide-Out Navigation Drawer */}
      <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DialogContent side="right" data-testid="mobile-menu-drawer">
          <DialogHeader className="border-b border-border px-4 py-4 pr-14">
            <DialogTitle className="text-base">{APP_NAME} Menu</DialogTitle>
            <DialogDescription className="sr-only">
              Navigate between sections, switch theme, or sign out.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
            {/* Authenticated User Profile Summary */}
            <Link
              href={profileHref}
              prefetch={false}
              onClick={() => setDrawerOpen(false)}
              className="flex min-h-14 items-center gap-3 rounded-xl border border-border bg-muted/40 p-3 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="size-11">
                {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                <AvatarFallback>{initials}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
                <p className="truncate text-xs text-muted-foreground">@{user.username}</p>
              </div>
            </Link>

            {/* Full Navigation Links */}
            <nav aria-label="Drawer navigation" className="space-y-1">
              <Link
                href={profileHref}
                prefetch={false}
                onClick={() => setDrawerOpen(false)}
                aria-current={isProfileActive ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isProfileActive
                    ? 'bg-primary/10 text-primary'
                    : 'text-foreground hover:bg-accent',
                )}
              >
                <User className="size-5 shrink-0" aria-hidden="true" />
                <span>Profile</span>
              </Link>

              {[...PRIMARY_NAV_ITEMS, ...SECONDARY_NAV_ITEMS].map((item) => {
                const Icon = NAV_ICONS[item.id];
                const active = isNavItemActive(pathname, item.href);
                const badge = getItemBadge(item, liveUnreadMessagesCount, liveUnreadNotificationsCount);

                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    prefetch={item.prefetch}
                    onClick={() => setDrawerOpen(false)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-h-11 items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-primary/10 text-primary'
                        : 'text-foreground hover:bg-accent',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <Icon className="size-5 shrink-0" aria-hidden={true} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {badge ? (
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold text-destructive-foreground">
                        {badge}
                      </span>
                    ) : null}
                  </Link>
                );
              })}
            </nav>

            {/* Inline Theme Selector */}
            <div className="space-y-2 border-t border-border pt-4">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Appearance
              </p>
              <ThemeToggle variant="segmented" />
            </div>
          </div>

          <div className="border-t border-border p-4">
            <SignOutButton className="min-h-11 w-full justify-center" />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
