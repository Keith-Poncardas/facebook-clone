'use client';

import { useState } from 'react';
import { Clock, Rss, Send, UserCheck, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { FRIENDS_HUB_TABS, type FriendsHubTab } from '@/lib/friends-tabs';
import {
  type PaginatedSocialList,
  type SocialListItem,
  type ViewerRelationship,
} from '@/lib/social-relationships';
import { cn } from '@/lib/utils';
import { SocialUserRow } from './social-user-row';

export { FRIENDS_HUB_TABS, type FriendsHubTab };

export interface FriendsHubProps {
  currentUsername: string;
  initialTab: FriendsHubTab;
  initialItems: SocialListItem[];
  initialNextCursor: string | null;
  initialRequestCounts: {
    incoming: number;
    outgoing: number;
  };
}

const TAB_META: Record<
  FriendsHubTab,
  {
    label: string;
    emptyTitle: string;
    emptyDescription: string;
  }
> = {
  friends: {
    label: 'Friends',
    emptyTitle: 'No friends yet',
    emptyDescription:
      'Mutual friends you accept will appear here. Friendships remain strictly separate from Following.',
  },
  incoming: {
    label: 'Requests',
    emptyTitle: 'No incoming friend requests',
    emptyDescription: 'When someone sends you a friend request, you can accept or reject it here.',
  },
  outgoing: {
    label: 'Sent',
    emptyTitle: 'No pending sent requests',
    emptyDescription: 'Outgoing friend requests awaiting a response appear here.',
  },
  followers: {
    label: 'Followers',
    emptyTitle: 'No followers yet',
    emptyDescription:
      'People who follow your public updates appear here without requiring a mutual friendship.',
  },
  following: {
    label: 'Following',
    emptyTitle: 'Not following anyone yet',
    emptyDescription:
      'People you follow for public updates appear here. Unfollowing never unfriends a mutual friend.',
  },
};

function buildTabEndpoint(tab: FriendsHubTab, username: string, cursor?: string): string {
  const params = new URLSearchParams({ limit: '20' });
  if (cursor) {
    params.set('cursor', cursor);
  }
  if (tab === 'friends') {
    return `/api/friends?${params.toString()}`;
  }
  if (tab === 'incoming') {
    params.set('direction', 'incoming');
    return `/api/friends/requests?${params.toString()}`;
  }
  if (tab === 'outgoing') {
    params.set('direction', 'outgoing');
    return `/api/friends/requests?${params.toString()}`;
  }
  if (tab === 'followers') {
    return `/api/users/${encodeURIComponent(username)}/followers?${params.toString()}`;
  }
  return `/api/users/${encodeURIComponent(username)}/following?${params.toString()}`;
}

function renderTabIcon(tab: FriendsHubTab) {
  switch (tab) {
    case 'friends':
      return <UserCheck className="size-4 shrink-0" aria-hidden="true" />;
    case 'incoming':
      return <Clock className="size-4 shrink-0" aria-hidden="true" />;
    case 'outgoing':
      return <Send className="size-4 shrink-0" aria-hidden="true" />;
    case 'followers':
      return <Users className="size-4 shrink-0" aria-hidden="true" />;
    case 'following':
      return <Rss className="size-4 shrink-0" aria-hidden="true" />;
  }
}

export function FriendsHub({
  currentUsername,
  initialTab,
  initialItems,
  initialNextCursor,
  initialRequestCounts,
}: FriendsHubProps) {
  const [activeTab, setActiveTab] = useState<FriendsHubTab>(initialTab);
  const [items, setItems] = useState<SocialListItem[]>(initialItems);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [requestCounts, setRequestCounts] = useState(initialRequestCounts);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function loadTab(tab: FriendsHubTab, cursor?: string) {
    const isAppending = Boolean(cursor);
    if (isAppending) {
      setLoadingMore(true);
    } else {
      setLoading(true);
      setItems([]);
      setNextCursor(null);
    }
    setErrorMessage(null);

    try {
      const response = await fetch(buildTabEndpoint(tab, currentUsername, cursor));
      if (!response.ok) {
        setErrorMessage('Unable to load connections right now. Please try again.');
        return;
      }

      const data = (await response.json()) as PaginatedSocialList & {
        counts?: { incoming: number; outgoing: number };
      };
      setItems((prev) => (isAppending ? [...prev, ...data.items] : data.items));
      setNextCursor(data.nextCursor);
      if (data.counts) {
        setRequestCounts(data.counts);
      }
    } catch {
      setErrorMessage('Network error while loading connections.');
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  function handleSelectTab(tab: FriendsHubTab) {
    if (tab === activeTab) {
      return;
    }
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      const nextUrl = tab === 'friends' ? '/friends' : `/friends?tab=${tab}`;
      window.history.replaceState(null, '', nextUrl);
    }
    void loadTab(tab);
  }

  function handleItemRelationshipChange(
    userId: string,
    next: ViewerRelationship,
    prev: ViewerRelationship,
  ) {
    // Update pending tab badges cleanly when incoming/outgoing requests resolve.
    if (
      prev.friendshipStatus === 'PENDING_INCOMING' &&
      next.friendshipStatus !== 'PENDING_INCOMING'
    ) {
      setRequestCounts((c) => ({ ...c, incoming: Math.max(0, c.incoming - 1) }));
    }
    if (
      prev.friendshipStatus === 'PENDING_OUTGOING' &&
      next.friendshipStatus !== 'PENDING_OUTGOING'
    ) {
      setRequestCounts((c) => ({ ...c, outgoing: Math.max(0, c.outgoing - 1) }));
    }
    if (
      prev.friendshipStatus !== 'PENDING_OUTGOING' &&
      next.friendshipStatus === 'PENDING_OUTGOING'
    ) {
      setRequestCounts((c) => ({ ...c, outgoing: c.outgoing + 1 }));
    }

    setItems((current) => {
      // Remove rows that no longer belong to the active tab (e.g., unfriended in Friends tab,
      // accepted/rejected in Incoming tab, canceled in Sent tab, unfollowed in Following tab).
      if (
        (activeTab === 'friends' && next.friendshipStatus !== 'FRIENDS') ||
        (activeTab === 'incoming' && next.friendshipStatus !== 'PENDING_INCOMING') ||
        (activeTab === 'outgoing' && next.friendshipStatus !== 'PENDING_OUTGOING') ||
        (activeTab === 'following' && !next.isFollowing)
      ) {
        return current.filter((item) => item.user.id !== userId);
      }

      return current.map((item) =>
        item.user.id === userId ? { ...item, relationship: next } : item,
      );
    });
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3 p-4 sm:p-5">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
              Friends &amp; Following
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Manage mutual friendships and one-way following independently.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Social connections"
            className="flex flex-wrap gap-2 border-t border-border pt-3"
          >
            {FRIENDS_HUB_TABS.map((tab) => {
              const selected = activeTab === tab;
              const badgeCount =
                tab === 'incoming'
                  ? requestCounts.incoming
                  : tab === 'outgoing'
                    ? requestCounts.outgoing
                    : 0;

              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`friends-tab-${tab}`}
                  onClick={() => handleSelectTab(tab)}
                  className={cn(
                    'inline-flex min-h-11 items-center gap-2 rounded-lg px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selected
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted/60 text-foreground hover:bg-muted',
                  )}
                >
                  {renderTabIcon(tab)}
                  <span>{TAB_META[tab].label}</span>
                  {badgeCount > 0 ? (
                    <span
                      className={cn(
                        'inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-semibold leading-none',
                        selected
                          ? 'bg-primary-foreground/20 text-primary-foreground'
                          : 'bg-primary/15 text-primary',
                      )}
                    >
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {errorMessage ? (
        <Card>
          <CardContent className="p-4">
            <p role="alert" className="text-sm text-destructive">
              {errorMessage}
            </p>
          </CardContent>
        </Card>
      ) : null}

      <section role="tabpanel" aria-label={TAB_META[activeTab].label} className="space-y-3">
        {loading ? (
          <div className="space-y-3" aria-busy="true">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Users className="size-6" />}
            title={TAB_META[activeTab].emptyTitle}
            description={TAB_META[activeTab].emptyDescription}
          />
        ) : (
          <>
            {items.map((item) => (
              <SocialUserRow
                key={item.user.id}
                user={item.user}
                relationship={item.relationship}
                onRelationshipChange={(next, prev) =>
                  handleItemRelationshipChange(item.user.id, next, prev)
                }
              />
            ))}

            {nextCursor ? (
              <div className="pt-2 text-center">
                <Button
                  type="button"
                  variant="secondary"
                  className="min-h-11"
                  disabled={loadingMore}
                  onClick={() => loadTab(activeTab, nextCursor)}
                  data-testid="friends-load-more"
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
