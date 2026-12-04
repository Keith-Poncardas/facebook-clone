'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { LIMITS } from '@repo/shared';
import { Compass, Loader2, Newspaper, Users } from 'lucide-react';
import { StoryTray } from '@/components/stories/story-tray';
import { createEmptyStoryFeed } from '@/components/stories/story-preset-utils';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  type PaginatedPostsResponse,
  type PostDto,
  type SharePostMutationResult,
} from '@/lib/post-types';
import { type StoryFeedResponseDto } from '@/lib/story-types';
import { PostCard } from './post-card';
import { PostComposer, type PostComposerUser } from './post-composer';

export interface NewsfeedViewProps {
  user: PostComposerUser;
  initialPosts: PostDto[];
  initialNextCursor: string | null;
  initialStoryFeed?: StoryFeedResponseDto;
}

export function NewsfeedView({
  user,
  initialPosts,
  initialNextCursor,
  initialStoryFeed,
}: NewsfeedViewProps) {
  const [posts, setPosts] = useState<PostDto[]>(initialPosts);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const isFetchingRef = useRef(false);

  const handlePostCreated = useCallback((created: PostDto) => {
    setPosts((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
  }, []);

  const handlePostUpdated = useCallback((updated: PostDto) => {
    setPosts((prev) =>
      prev.map((item) => {
        if (item.id === updated.id) {
          return updated;
        }
        // If an original post's visibility was downgraded from PUBLIC, update any in-view shares.
        if (
          updated.visibility !== 'PUBLIC' &&
          item.isShare &&
          item.sharedPostId === updated.id
        ) {
          return {
            ...item,
            sharedPostId: null,
            sharedPost: { status: 'UNAVAILABLE' },
          };
        }
        return item;
      }),
    );
  }, []);

  const handlePostDeleted = useCallback((postId: string) => {
    setPosts((prev) =>
      prev
        .filter((item) => item.id !== postId)
        .map((item) => {
          if (item.isShare && item.sharedPostId === postId) {
            return {
              ...item,
              sharedPostId: null,
              sharedPost: { status: 'UNAVAILABLE' },
            };
          }
          return item;
        }),
    );
  }, []);

  const handlePostShared = useCallback((result: SharePostMutationResult) => {
    setPosts((prev) => {
      const updatedExisting = prev
        .filter((item) => item.id !== result.post.id)
        .map((item) =>
          item.id === result.sharedOriginalPostId
            ? {
                ...item,
                counts: {
                  ...item.counts,
                  shares: result.originalSharesCount,
                },
              }
            : item,
        );
      return [result.post, ...updatedExisting];
    });
  }, []);

  const loadMore = useCallback(async () => {
    if (!nextCursor || isFetchingRef.current) {
      return;
    }

    isFetchingRef.current = true;
    setLoadError(null);
    setIsLoadingMore(true);

    try {
      const params = new URLSearchParams({
        cursor: nextCursor,
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      const response = await fetch(`/api/feed?${params.toString()}`);

      const payload = (await response.json().catch(() => null)) as
        | (PaginatedPostsResponse & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setLoadError(payload?.error?.message ?? 'Could not load more posts. Please try again.');
        return;
      }

      setPosts((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const fresh = payload.items.filter((item) => !seen.has(item.id));
        return [...prev, ...fresh];
      });
      setNextCursor(payload.nextCursor ?? null);
    } catch {
      setLoadError('Network error while loading more posts. Please try again.');
    } finally {
      isFetchingRef.current = false;
      setIsLoadingMore(false);
    }
  }, [nextCursor]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (
      !sentinel ||
      !nextCursor ||
      loadError ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore();
        }
      },
      { rootMargin: '200px' },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [nextCursor, loadError, loadMore]);

  return (
    <div className="space-y-4">
      <PostComposer user={user} onPostCreated={handlePostCreated} />

      <StoryTray
        currentUser={user}
        initialFeed={initialStoryFeed ?? createEmptyStoryFeed()}
      />

      {posts.length === 0 ? (
        <EmptyState
          icon={<Newspaper className="size-6" />}
          title={`Welcome to your feed, ${user.name}`}
          description="Your newsfeed shows your own posts, accepted friends' posts, and public posts from people you follow."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button asChild variant="default" size="sm" className="gap-1.5">
                <Link href="/search">
                  <Compass className="size-4" aria-hidden="true" />
                  Discover People
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="gap-1.5">
                <Link href="/friends">
                  <Users className="size-4" aria-hidden="true" />
                  Manage friends &amp; following
                </Link>
              </Button>
            </div>
          }
        />
      ) : (
        <section aria-label="Newsfeed posts" className="space-y-4">
          {posts.map((post) => (
            <PostCard
              key={post.id}
              post={post}
              isAuthenticated={true}
              onUpdated={handlePostUpdated}
              onDeleted={handlePostDeleted}
              onShared={handlePostShared}
            />
          ))}
        </section>
      )}

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span>{loadError}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadMore()}>
            Retry
          </Button>
        </div>
      ) : null}

      {nextCursor ? (
        <div className="flex flex-col items-center gap-2 pt-1">
          <div ref={sentinelRef} aria-hidden="true" className="h-1 w-full" />
          <Button
            type="button"
            variant="outline"
            onClick={() => void loadMore()}
            disabled={isLoadingMore}
            className="min-h-10 min-w-40"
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
      ) : posts.length > 0 ? (
        <p className="py-2 text-center text-xs text-muted-foreground">
          You&apos;re all caught up.
        </p>
      ) : null}
    </div>
  );
}
