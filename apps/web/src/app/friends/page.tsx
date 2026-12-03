import { getDb } from '@repo/db';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { FriendsHub } from '@/components/social/friends-hub';
import { requirePageSession } from '@/lib/auth-guards';
import { listUserFollowers, listUserFollowing } from '@/lib/follows';
import { parseFriendsHubTab } from '@/lib/friends-tabs';
import { listPendingFriendRequests, listUserFriends } from '@/lib/friendships';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Friends & Following',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface FriendsPageProps {
  searchParams: Promise<{ tab?: string }>;
}

export default async function FriendsPage({ searchParams }: FriendsPageProps) {
  const [session, params] = await Promise.all([
    requirePageSession('/friends'),
    searchParams,
  ]);

  const initialTab = parseFriendsHubTab(params.tab);
  const db = getDb();
  const userId = session.user.id;

  const [initialRequestsMeta, initialTabData, unreadMessagesCount, unreadNotificationsCount] =
    await Promise.all([
      listPendingFriendRequests(db, userId, {
        direction: initialTab === 'outgoing' ? 'outgoing' : 'incoming',
        limit: initialTab === 'incoming' || initialTab === 'outgoing' ? 20 : 1,
      }),
      initialTab === 'friends'
        ? listUserFriends(db, userId, { limit: 20, viewerId: userId })
        : initialTab === 'followers'
          ? listUserFollowers(db, userId, { limit: 20, viewerId: userId })
          : initialTab === 'following'
            ? listUserFollowing(db, userId, { limit: 20, viewerId: userId })
            : Promise.resolve(null),
      getUnreadMessagesCount(db, userId),
      getServerUnreadNotificationsCount(db, userId),
    ]);

  const activeList =
    initialTab === 'incoming' || initialTab === 'outgoing'
      ? initialRequestsMeta
      : (initialTabData ?? { items: [], nextCursor: null });

  const shellUser = {
    id: session.user.id,
    name: session.user.name,
    username: session.user.username,
    image: session.user.image,
    themePreference: session.user.themePreference,
  };

  return (
    <AppShell
      user={shellUser}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={unreadNotificationsCount}
    >
      <FriendsHub
        currentUsername={session.user.username}
        initialTab={initialTab}
        initialItems={activeList.items}
        initialNextCursor={activeList.nextCursor}
        initialRequestCounts={initialRequestsMeta.counts}
      />
    </AppShell>
  );
}
