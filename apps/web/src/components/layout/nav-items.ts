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
   * Routes not yet implemented in P2-S2 disable Next.js prefetch to avoid
   * spurious 404 prefetch console errors before Phase 3 / Phase 5 land.
   */
  prefetch: boolean;
  badgeKey?: NavBadgeKey;
}

export const PRIMARY_NAV_ITEMS: readonly ShellNavItem[] = [
  { id: 'feed', label: 'Feed', href: '/feed', prefetch: true },
  { id: 'friends', label: 'Friends', href: '/friends', prefetch: true },
  {
    id: 'messages',
    label: 'Messages',
    href: '/messages',
    prefetch: true,
    badgeKey: 'messages',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    href: '/notifications',
    prefetch: true,
    badgeKey: 'notifications',
  },
] as const;

export const SECONDARY_NAV_ITEMS: readonly ShellNavItem[] = [
  { id: 'search', label: 'Search & Discover', href: '/search', prefetch: true },
  { id: 'settings', label: 'Settings', href: '/settings', prefetch: true },
] as const;

export function isNavItemActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) {
    return false;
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
