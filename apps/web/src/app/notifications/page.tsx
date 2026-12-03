import { getDb } from '@repo/db';
import { LIMITS } from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { NotificationsView } from '@/components/notifications/notifications-view';
import { requirePageSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { parseNotificationFilter } from '@/lib/notification-types';
import { listNotifications, type NotificationRedisClientLike } from '@/lib/notifications';
import { listDiscoverPeople } from '@/lib/search';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Notifications',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface NotificationsPageProps {
  searchParams: Promise<{ filter?: string | string[] }>;
}

function getSafeRedis(): NotificationRedisClientLike | null {
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

export default async function NotificationsPage({ searchParams }: NotificationsPageProps) {
  const [active, params] = await Promise.all([
    requirePageSession('/notifications'),
    searchParams,
  ]);

  const rawFilter = Array.isArray(params.filter) ? params.filter[0] : params.filter;
  const initialFilter = parseNotificationFilter(rawFilter);

  const db = getDb();
  const redis = getSafeRedis();
  const viewerId = active.user.id;

  const [initialNotifications, initialDiscover, unreadMessagesCount] = await Promise.all([
    listNotifications({ db, redis }, viewerId, {
      filter: initialFilter,
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    }),
    listDiscoverPeople({ db }, viewerId, { limit: 5 }),
    getUnreadMessagesCount(db, viewerId),
  ]);

  const shellUser = {
    id: active.user.id,
    name: active.user.name,
    username: active.user.username,
    image: active.user.image,
    themePreference: active.user.themePreference,
  };

  return (
    <AppShell
      user={shellUser}
      initialDiscoverPeople={initialDiscover.items}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={initialNotifications.unreadCount}
      mobileFlush={true}
      realtimeUrl={process.env.NEXT_PUBLIC_REALTIME_URL ?? null}
    >
      <NotificationsView
        initialItems={initialNotifications.items}
        initialNextCursor={initialNotifications.nextCursor}
        initialUnreadCount={initialNotifications.unreadCount}
        initialFilter={initialFilter}
      />
    </AppShell>
  );
}
