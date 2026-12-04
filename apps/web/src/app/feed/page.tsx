import { getDb } from '@repo/db';
import { LIMITS } from '@repo/shared';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { NewsfeedView } from '@/components/posts/newsfeed-view';
import { requirePageSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { listNewsfeedPosts } from '@/lib/posts';
import { listDiscoverPeople } from '@/lib/search';
import { NOINDEX_ROBOTS } from '@/lib/seo';
import { listStoryFeed } from '@/lib/stories';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Newsfeed',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

export default async function FeedPage() {
  const active = await requirePageSession('/feed');
  const shellUser = {
    id: active.user.id,
    name: active.user.name,
    username: active.user.username,
    image: active.user.image,
    themePreference: active.user.themePreference,
  };

  const db = getDb();
  const [
    initialFeed,
    initialStoryFeed,
    initialDiscover,
    unreadMessagesCount,
    unreadNotificationsCount,
  ] = await Promise.all([
    listNewsfeedPosts({ db }, active.user.id, {
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    }),
    listStoryFeed({ db }, active.user.id),
    listDiscoverPeople({ db }, active.user.id, { limit: 5 }),
    getUnreadMessagesCount(db, active.user.id),
    getServerUnreadNotificationsCount(db, active.user.id),
  ]);

  return (
    <AppShell
      user={shellUser}
      initialDiscoverPeople={initialDiscover.items}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={unreadNotificationsCount}
    >
      <NewsfeedView
        user={shellUser}
        initialPosts={initialFeed.items}
        initialNextCursor={initialFeed.nextCursor}
        initialStoryFeed={initialStoryFeed}
      />
    </AppShell>
  );
}
