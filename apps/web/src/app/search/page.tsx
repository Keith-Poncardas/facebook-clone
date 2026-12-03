import { getDb } from '@repo/db';
import { LIMITS } from '@repo/shared';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { SearchView } from '@/components/search/search-view';
import { requirePageSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { type PostDto } from '@/lib/post-types';
import { listDiscoverPeople, searchPublicPosts, searchUsers } from '@/lib/search';
import {
  type DiscoverPersonItem,
  parseSearchTab,
  type SearchUserItem,
} from '@/lib/search-types';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Search & Discover',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface SearchPageProps {
  searchParams: Promise<{ q?: string; tab?: string }>;
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const [active, params] = await Promise.all([
    requirePageSession('/search'),
    searchParams,
  ]);

  const rawQuery = typeof params.q === 'string' ? params.q.trim() : '';
  const initialQuery =
    rawQuery.length > LIMITS.SEARCH_QUERY_MAX_LENGTH
      ? rawQuery.slice(0, LIMITS.SEARCH_QUERY_MAX_LENGTH)
      : rawQuery;
  const initialTab = parseSearchTab(params.tab);

  const db = getDb();
  const viewerId = active.user.id;

  let initialUsers: SearchUserItem[] = [];
  let initialUsersNextCursor: string | null = null;
  let initialPosts: PostDto[] = [];
  let initialPostsNextCursor: string | null = null;
  let initialDiscover: DiscoverPersonItem[] = [];
  let initialDiscoverNextCursor: string | null = null;
  let initialDiscoverLoaded = false;
  let sidebarDiscover: DiscoverPersonItem[] = [];
  const unreadMessagesCountPromise = getUnreadMessagesCount(db, viewerId);
  const unreadNotificationsCountPromise = getServerUnreadNotificationsCount(db, viewerId);

  if (initialQuery.length > 0) {
    const [searchResult, sidebarResult] = await Promise.all([
      initialTab === 'posts'
        ? searchPublicPosts({ db }, viewerId, {
            q: initialQuery,
            limit: LIMITS.DEFAULT_PAGE_SIZE,
          })
        : searchUsers({ db }, viewerId, {
            q: initialQuery,
            limit: LIMITS.DEFAULT_PAGE_SIZE,
          }),
      listDiscoverPeople({ db }, viewerId, { limit: 5 }),
    ]);

    if (searchResult.tab === 'posts') {
      initialPosts = searchResult.items;
      initialPostsNextCursor = searchResult.nextCursor;
    } else {
      initialUsers = searchResult.items;
      initialUsersNextCursor = searchResult.nextCursor;
    }
    sidebarDiscover = sidebarResult.items;
  } else {
    const discoverResult = await listDiscoverPeople({ db }, viewerId, {
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    });
    initialDiscover = discoverResult.items;
    initialDiscoverNextCursor = discoverResult.nextCursor;
    initialDiscoverLoaded = true;
    sidebarDiscover = discoverResult.items.slice(0, 5);
  }

  const [unreadMessagesCount, unreadNotificationsCount] = await Promise.all([
    unreadMessagesCountPromise,
    unreadNotificationsCountPromise,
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
      initialDiscoverPeople={sidebarDiscover}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={unreadNotificationsCount}
    >
      <SearchView
        key={`${initialQuery}::${initialTab}`}
        initialQuery={initialQuery}
        initialTab={initialTab}
        initialUsers={initialUsers}
        initialUsersNextCursor={initialUsersNextCursor}
        initialPosts={initialPosts}
        initialPostsNextCursor={initialPostsNextCursor}
        initialDiscover={initialDiscover}
        initialDiscoverNextCursor={initialDiscoverNextCursor}
        initialDiscoverLoaded={initialDiscoverLoaded}
      />
    </AppShell>
  );
}
