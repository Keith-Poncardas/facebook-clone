export type NavIconKey =
  | 'feed'
  | 'friends'
  | 'messages'
  | 'notifications'
  | 'search'
  | 'settings';

export type NavBadgeKey = 'messages' | 'notifications';

export interface ShellNavItem {
  id: NavIconKey;
  label: string;
  href: string;
  /**
   * Keep `prefetch: false` for all authenticated dynamic routes so Next.js does
   * not eagerly cache full RSC payloads in the Client Router Cache across
   * real-time notification, messaging, friend request, and feed updates.
   */
  prefetch: boolean;
  badgeKey?: NavBadgeKey;
}

export const PRIMARY_NAV_ITEMS: readonly ShellNavItem[] = [
  { id: 'feed', label: 'Feed', href: '/', prefetch: false },
  { id: 'friends', label: 'Friends', href: '/friends', prefetch: false },
  {
    id: 'messages',
    label: 'Messages',
    href: '/messages',
    prefetch: false,
    badgeKey: 'messages',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    href: '/notifications',
    prefetch: false,
    badgeKey: 'notifications',
  },
] as const;

export const SECONDARY_NAV_ITEMS: readonly ShellNavItem[] = [
  { id: 'search', label: 'Search & Discover', href: '/search', prefetch: false },
  { id: 'settings', label: 'Settings', href: '/settings', prefetch: false },
] as const;

export function isNavItemActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) {
    return false;
  }
  if (href === '/') {
    return pathname === '/';
  }
  if (pathname === href) {
    return true;
  }
  return pathname.startsWith(`${href}/`);
}

export function formatBadgeCount(count?: number): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return null;
  }
  const normalized = Math.floor(count);
  return normalized > 99 ? '99+' : String(normalized);
}
