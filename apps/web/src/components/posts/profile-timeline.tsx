'use client';

import { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  type PaginatedPostsResponse,
  type PostDto,
  type SharePostMutationResult,
} from '@/lib/post-types';
import { PostCard } from './post-card';
import { PostComposer, type PostComposerUser } from './post-composer';

export interface ProfileTimelineProps {
  profileUsername: string;
  profileName: string;
  isOwnProfile: boolean;
  isAuthenticated?: boolean;
  composerUser: PostComposerUser | null;
  initialPosts: PostDto[];
  initialNextCursor: string | null;
}

export function ProfileTimeline({
  profileUsername,
  profileName,
  isOwnProfile,
  isAuthenticated = false,
  composerUser,
  initialPosts,
  initialNextCursor,
}: ProfileTimelineProps) {
  const [posts, setPosts] = useState<PostDto[]>(initialPosts);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  function handlePostCreated(created: PostDto) {
    setPosts((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
  }

  function handlePostUpdated(updated: PostDto) {
    setPosts((prev) =>
      prev.map((item) => {
        if (item.id === updated.id) {
          return updated;
        }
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
  }

  function handlePostDeleted(postId: string) {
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
  }

  function handlePostShared(result: SharePostMutationResult) {
    setPosts((prev) => {
      const updated = prev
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
      return isOwnProfile ? [result.post, ...updated] : updated;
    });
  }

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore) {
      return;
    }

    setLoadError(null);
    setIsLoadingMore(true);

    try {
      const params = new URLSearchParams({ cursor: nextCursor, limit: '10' });
      const response = await fetch(
        `/api/users/${encodeURIComponent(profileUsername)}/posts?${params.toString()}`,
      );

      const payload = (await response.json().catch(() => null)) as
        | (PaginatedPostsResponse & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload || !Array.isArray(payload.items)) {
        setLoadError(payload?.error?.message ?? 'Could not load more posts. Please try again.');
        return;
      }

      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const fresh = payload.items.filter((p) => !seen.has(p.id));
        return [...prev, ...fresh];
      });
      setNextCursor(payload.nextCursor ?? null);
    } catch {
      setLoadError('Network error while loading more posts.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  return (
    <section aria-label="Profile posts" className="relative space-y-4">
      <h2 className="sr-only">Posts by {profileName}</h2>
      {isOwnProfile && composerUser ? (
        <PostComposer user={composerUser} onPostCreated={handlePostCreated} />
      ) : null}

      {posts.length === 0 ? (
        <EmptyState
          icon={<FileText className="size-6" />}
          title="No posts yet"
          description={
            isOwnProfile
              ? 'Share your first update or photo above to populate your timeline.'
              : `${profileName} hasn't shared any posts visible to you yet.`
          }
        />
      ) : (
        <div className="space-y-4">
          {posts.map((post) => (
            <article key={post.id} aria-label={`Post by ${post.author.name}`}>
              <PostCard
                post={post}
                isAuthenticated={isAuthenticated}
                onUpdated={handlePostUpdated}
                onDeleted={handlePostDeleted}
                onShared={handlePostShared}
              />
            </article>
          ))}
        </div>
      )}

      {loadError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {loadError}
        </p>
      ) : null}

      {nextCursor ? (
        <div className="flex justify-center pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={handleLoadMore}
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
      ) : null}
    </section>
  );
}
