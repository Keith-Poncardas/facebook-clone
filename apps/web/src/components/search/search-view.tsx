'use client';

import { useCallback, useRef, useState } from 'react';
import { APP_NAME, LIMITS, type SearchTab } from '@repo/shared';
import { Compass, FileText, Loader2, Search, Users, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { PostCard } from '@/components/posts/post-card';
import { SocialUserRow } from '@/components/social/social-user-row';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { type PostDto, type SharePostMutationResult } from '@/lib/post-types';
import {
  type DiscoverPeopleResponse,
  type DiscoverPersonItem,
  type SearchPostsResponse,
  type SearchUserItem,
  type SearchUsersResponse,
} from '@/lib/search-types';
import { type ViewerRelationship } from '@/lib/social-relationships';
import { cn } from '@/lib/utils';

export interface SearchViewProps {
  initialQuery: string;
  initialTab: SearchTab;
  initialUsers: SearchUserItem[];
  initialUsersNextCursor: string | null;
  initialPosts: PostDto[];
  initialPostsNextCursor: string | null;
  initialDiscover: DiscoverPersonItem[];
  initialDiscoverNextCursor: string | null;
  initialDiscoverLoaded: boolean;
}

interface ApiErrorPayload {
  error?: {
    message?: string;
  };
}

function buildSearchUrl(query: string, tab: SearchTab): string {
  const params = new URLSearchParams();
  if (query.length > 0) {
    params.set('q', query);
    if (tab !== 'users') {
      params.set('tab', tab);
    }
  }
  const qs = params.toString();
  return qs.length > 0 ? `/search?${qs}` : '/search';
}

export function SearchView({
  initialQuery,
  initialTab,
  initialUsers,
  initialUsersNextCursor,
  initialPosts,
  initialPostsNextCursor,
  initialDiscover,
  initialDiscoverNextCursor,
  initialDiscoverLoaded,
}: SearchViewProps) {
  const router = useRouter();
  const [inputValue, setInputValue] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [activeTab, setActiveTab] = useState<SearchTab>(initialTab);

  const [userResults, setUserResults] = useState<SearchUserItem[]>(initialUsers);
  const [usersNextCursor, setUsersNextCursor] = useState<string | null>(initialUsersNextCursor);

  const [postResults, setPostResults] = useState<PostDto[]>(initialPosts);
  const [postsNextCursor, setPostsNextCursor] = useState<string | null>(initialPostsNextCursor);

  const [discoverItems, setDiscoverItems] = useState<DiscoverPersonItem[]>(initialDiscover);
  const [discoverNextCursor, setDiscoverNextCursor] = useState<string | null>(
    initialDiscoverNextCursor,
  );
  const [discoverLoaded, setDiscoverLoaded] = useState<boolean>(initialDiscoverLoaded);

  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeRequestRef = useRef<AbortController | null>(null);

  const runSearch = useCallback(
    async (query: string, tab: SearchTab) => {
      activeRequestRef.current?.abort();
      const controller = new AbortController();
      activeRequestRef.current = controller;

      setErrorMessage(null);
      setIsSearching(true);
      setActiveQuery(query);
      setActiveTab(tab);
      router.replace(buildSearchUrl(query, tab), { scroll: false });

      try {
        const params = new URLSearchParams({
          q: query,
          tab,
          limit: String(LIMITS.DEFAULT_PAGE_SIZE),
        });
        const response = await fetch(`/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => null)) as
          | (SearchUsersResponse | SearchPostsResponse | ApiErrorPayload)
          | null;

        if (controller.signal.aborted) {
          return;
        }

        if (!response.ok || !payload || !('tab' in payload)) {
          const message =
            payload && 'error' in payload && payload.error?.message
              ? payload.error.message
              : 'Could not complete search. Please try again.';
          setErrorMessage(message);
          return;
        }

        if (payload.tab === 'posts') {
          setPostResults(payload.items);
          setPostsNextCursor(payload.nextCursor ?? null);
        } else {
          setUserResults(payload.items);
          setUsersNextCursor(payload.nextCursor ?? null);
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }
        setErrorMessage('Network error while searching. Please try again.');
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    },
    [router],
  );

  const loadDiscoverInitial = useCallback(async () => {
    activeRequestRef.current?.abort();
    const controller = new AbortController();
    activeRequestRef.current = controller;

    setErrorMessage(null);
    setIsSearching(true);

    try {
      const params = new URLSearchParams({
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      const response = await fetch(`/api/discover/people?${params.toString()}`, {
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as
        | (DiscoverPeopleResponse & ApiErrorPayload)
        | null;

      if (controller.signal.aborted) {
        return;
      }

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setErrorMessage(
          payload?.error?.message ?? 'Could not load suggested people. Please try again.',
        );
        return;
      }

      setDiscoverItems(payload.items);
      setDiscoverNextCursor(payload.nextCursor ?? null);
      setDiscoverLoaded(true);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      setErrorMessage('Network error while loading suggestions. Please try again.');
    } finally {
      if (!controller.signal.aborted) {
        setIsSearching(false);
      }
    }
  }, []);

  function handleClear() {
    setInputValue('');
    setActiveQuery('');
    setErrorMessage(null);
    router.replace('/search', { scroll: false });
    if (!discoverLoaded) {
      void loadDiscoverInitial();
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = inputValue.trim();
    if (trimmed.length === 0) {
      handleClear();
      return;
    }
    void runSearch(trimmed, activeTab);
  }

  function handleSelectTab(nextTab: SearchTab) {
    if (nextTab === activeTab) {
      return;
    }
    setActiveTab(nextTab);
    if (activeQuery.length > 0) {
      void runSearch(activeQuery, nextTab);
    }
  }

  async function handleLoadMoreUsers() {
    if (!activeQuery || !usersNextCursor || isLoadingMore) {
      return;
    }
    setErrorMessage(null);
    setIsLoadingMore(true);
    try {
      const params = new URLSearchParams({
        q: activeQuery,
        tab: 'users',
        cursor: usersNextCursor,
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      const response = await fetch(`/api/search?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | (SearchUsersResponse & ApiErrorPayload)
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setErrorMessage(payload?.error?.message ?? 'Could not load more people.');
        return;
      }

      setUserResults((prev) => {
        const seen = new Set(prev.map((item) => item.user.id));
        const fresh = payload.items.filter((item) => !seen.has(item.user.id));
        return [...prev, ...fresh];
      });
      setUsersNextCursor(payload.nextCursor ?? null);
    } catch {
      setErrorMessage('Network error while loading more people.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  async function handleLoadMorePosts() {
    if (!activeQuery || !postsNextCursor || isLoadingMore) {
      return;
    }
    setErrorMessage(null);
    setIsLoadingMore(true);
    try {
      const params = new URLSearchParams({
        q: activeQuery,
        tab: 'posts',
        cursor: postsNextCursor,
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      const response = await fetch(`/api/search?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | (SearchPostsResponse & ApiErrorPayload)
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setErrorMessage(payload?.error?.message ?? 'Could not load more posts.');
        return;
      }

      setPostResults((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const fresh = payload.items.filter((item) => !seen.has(item.id));
        return [...prev, ...fresh];
      });
      setPostsNextCursor(payload.nextCursor ?? null);
    } catch {
      setErrorMessage('Network error while loading more posts.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  async function handleLoadMoreDiscover() {
    if (!discoverNextCursor || isLoadingMore) {
      return;
    }
    setErrorMessage(null);
    setIsLoadingMore(true);
    try {
      const params = new URLSearchParams({
        cursor: discoverNextCursor,
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      const response = await fetch(`/api/discover/people?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | (DiscoverPeopleResponse & ApiErrorPayload)
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setErrorMessage(payload?.error?.message ?? 'Could not load more suggestions.');
        return;
      }

      setDiscoverItems((prev) => {
        const seen = new Set(prev.map((item) => item.user.id));
        const fresh = payload.items.filter((item) => !seen.has(item.user.id));
        return [...prev, ...fresh];
      });
      setDiscoverNextCursor(payload.nextCursor ?? null);
    } catch {
      setErrorMessage('Network error while loading more suggestions.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  function handleUserRelationshipChange(userId: string, next: ViewerRelationship) {
    setUserResults((prev) =>
      prev.map((entry) =>
        entry.user.id === userId ? { ...entry, relationship: next } : entry,
      ),
    );
    setDiscoverItems((prev) =>
      prev.map((entry) =>
        entry.user.id === userId ? { ...entry, relationship: next } : entry,
      ),
    );
  }

  function handlePostUpdated(updated: PostDto) {
    setPostResults((prev) => {
      // Public post search never displays non-public posts; remove if downgraded.
      const nextList =
        updated.visibility === 'PUBLIC'
          ? prev.map((item) => (item.id === updated.id ? updated : item))
          : prev.filter((item) => item.id !== updated.id);

      return nextList.map((item) => {
        if (
          updated.visibility !== 'PUBLIC' &&
          item.isShare &&
          item.sharedPostId === updated.id
        ) {
          return {
            ...item,
            sharedPostId: null,
            sharedPost: { status: 'UNAVAILABLE' as const },
          };
        }
        return item;
      });
    });
  }

  function handlePostDeleted(postId: string) {
    setPostResults((prev) =>
      prev
        .filter((item) => item.id !== postId)
        .map((item) => {
          if (item.isShare && item.sharedPostId === postId) {
            return {
              ...item,
              sharedPostId: null,
              sharedPost: { status: 'UNAVAILABLE' as const },
            };
          }
          return item;
        }),
    );
  }

  function handlePostShared(result: SharePostMutationResult) {
    setPostResults((prev) =>
      prev.map((item) =>
        item.id === result.sharedOriginalPostId
          ? {
              ...item,
              counts: {
                ...item.counts,
                shares: result.originalSharesCount,
              },
            }
          : item,
      ),
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              Search &amp; Discover
            </h1>
            <p className="text-sm text-muted-foreground">
              Find people by name or @username, search public posts, or discover new accounts.
            </p>
          </div>

          <form
            role="search"
            onSubmit={handleSubmit}
            className="flex flex-col gap-2 sm:flex-row sm:items-center"
          >
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={inputValue}
                onChange={(event) => setInputValue(event.target.value)}
                maxLength={LIMITS.SEARCH_QUERY_MAX_LENGTH}
                aria-label={`Search ${APP_NAME} users and public posts`}
                placeholder="Search people or public posts..."
                data-testid="search-page-input"
                className="min-h-11 w-full rounded-lg border border-input bg-background pl-9 pr-10 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              />
              {inputValue.length > 0 ? (
                <button
                  type="button"
                  onClick={handleClear}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <Button
              type="submit"
              className="min-h-11 shrink-0"
              disabled={isSearching}
              data-testid="search-page-submit"
            >
              {isSearching ? (
                <>
                  <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                  Searching...
                </>
              ) : (
                'Search'
              )}
            </Button>
          </form>

          {activeQuery.length > 0 ? (
            <div
              role="tablist"
              aria-label="Search categories"
              className="grid grid-cols-2 gap-2 border-t border-border pt-3"
            >
              <button
                type="button"
                role="tab"
                id="search-tab-users"
                aria-selected={activeTab === 'users'}
                aria-controls="search-panel-users"
                onClick={() => handleSelectTab('users')}
                data-testid="search-tab-users"
                className={cn(
                  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  activeTab === 'users'
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-secondary text-secondary-foreground hover:bg-accent',
                )}
              >
                <Users className="size-4" aria-hidden="true" />
                <span>Users</span>
              </button>

              <button
                type="button"
                role="tab"
                id="search-tab-posts"
                aria-selected={activeTab === 'posts'}
                aria-controls="search-panel-posts"
                onClick={() => handleSelectTab('posts')}
                data-testid="search-tab-posts"
                className={cn(
                  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  activeTab === 'posts'
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-secondary text-secondary-foreground hover:bg-accent',
                )}
              >
                <FileText className="size-4" aria-hidden="true" />
                <span>Public Posts</span>
              </button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorMessage}
        </div>
      ) : null}

      {activeQuery.length > 0 ? (
        activeTab === 'users' ? (
          <section
            id="search-panel-users"
            role="tabpanel"
            aria-labelledby="search-tab-users"
            className="space-y-3"
          >
            {isSearching ? (
              <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Searching people...
              </div>
            ) : userResults.length === 0 ? (
              <EmptyState
                icon={<Users className="size-6" />}
                title="No matching people found"
                description={`No registered profiles matched "${activeQuery}". Try a different display name or @username.`}
                action={
                  <Button type="button" variant="outline" size="sm" onClick={handleClear}>
                    Browse Discover People
                  </Button>
                }
              />
            ) : (
              <>
                <p className="text-xs font-medium text-muted-foreground">
                  People matching &ldquo;{activeQuery}&rdquo;
                </p>
                <div className="space-y-2.5" data-testid="search-users-results">
                  {userResults.map((item) => (
                    <SocialUserRow
                      key={item.user.id}
                      user={item.user}
                      relationship={item.relationship}
                      onRelationshipChange={(next) =>
                        handleUserRelationshipChange(item.user.id, next)
                      }
                    />
                  ))}
                </div>
                {usersNextCursor ? (
                  <div className="flex justify-center pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 min-w-44"
                      disabled={isLoadingMore}
                      onClick={() => void handleLoadMoreUsers()}
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                          Loading...
                        </>
                      ) : (
                        'Load more people'
                      )}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : (
          <section
            id="search-panel-posts"
            role="tabpanel"
            aria-labelledby="search-tab-posts"
            className="space-y-3"
          >
            {isSearching ? (
              <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                Searching public posts...
              </div>
            ) : postResults.length === 0 ? (
              <EmptyState
                icon={<FileText className="size-6" />}
                title="No matching public posts"
                description={`No public posts matched "${activeQuery}". Only public posts appear in search results.`}
              />
            ) : (
              <>
                <p className="text-xs font-medium text-muted-foreground">
                  Public posts matching &ldquo;{activeQuery}&rdquo;
                </p>
                <div className="space-y-4" data-testid="search-posts-results">
                  {postResults.map((post) => (
                    <PostCard
                      key={post.id}
                      post={post}
                      isAuthenticated={true}
                      onUpdated={handlePostUpdated}
                      onDeleted={handlePostDeleted}
                      onShared={handlePostShared}
                    />
                  ))}
                </div>
                {postsNextCursor ? (
                  <div className="flex justify-center pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 min-w-44"
                      disabled={isLoadingMore}
                      onClick={() => void handleLoadMorePosts()}
                    >
                      {isLoadingMore ? (
                        <>
                          <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                          Loading...
                        </>
                      ) : (
                        'Load more posts'
                      )}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        )
      ) : (
        <section aria-label="Discover People" className="space-y-3" data-testid="discover-people-section">
          <div className="flex items-center gap-2">
            <Compass className="size-5 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Discover People</h2>
          </div>

          {isSearching ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
              Loading suggestions...
            </div>
          ) : discoverItems.length === 0 ? (
            <EmptyState
              icon={<Compass className="size-6" />}
              title="You're all caught up"
              description="There are no new people to suggest right now. Use the search bar above to find anyone by name or @username."
            />
          ) : (
            <>
              <div className="space-y-2.5" data-testid="discover-people-list">
                {discoverItems.map((item) => (
                  <SocialUserRow
                    key={item.user.id}
                    user={item.user}
                    relationship={item.relationship}
                    onRelationshipChange={(next) =>
                      handleUserRelationshipChange(item.user.id, next)
                    }
                  />
                ))}
              </div>
              {discoverNextCursor ? (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 min-w-44"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMoreDiscover()}
                  >
                    {isLoadingMore ? (
                      <>
                        <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                        Loading...
                      </>
                    ) : (
                      'Load more suggestions'
                    )}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      )}
    </div>
  );
}
