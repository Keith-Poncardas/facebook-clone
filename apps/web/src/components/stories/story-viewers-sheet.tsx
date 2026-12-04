'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Eye, Loader2, RefreshCw, X } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage, getUserInitials } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { formatPostTimestamp } from '@/lib/post-types';
import { type StoryViewerDto, type StoryViewsListResponseDto } from '@/lib/story-types';

export interface StoryViewersSheetProps {
  storyId: string;
  open: boolean;
  onClose: () => void;
  onCountResolved?: (storyId: string, totalViews: number) => void;
}

interface ViewersFetchState {
  requestKey: string;
  viewers: StoryViewerDto[];
  totalViews: number | null;
  error: string | null;
}

export function StoryViewersSheet({
  storyId,
  open,
  onClose,
  onCountResolved,
}: StoryViewersSheetProps) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [fetchState, setFetchState] = useState<ViewersFetchState | null>(null);
  const onCountResolvedRef = useRef(onCountResolved);

  useEffect(() => {
    onCountResolvedRef.current = onCountResolved;
  }, [onCountResolved]);

  const currentRequestKey = `${storyId}:${reloadNonce}`;

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const requestKey = `${storyId}:${reloadNonce}`;

    void (async () => {
      try {
        const response = await fetch(`/api/stories/${encodeURIComponent(storyId)}/views`, {
          cache: 'no-store',
        });
        const payload = (await response.json().catch(() => null)) as
          | (StoryViewsListResponseDto & { error?: { message?: string } })
          | null;

        if (cancelled) {
          return;
        }

        if (!response.ok || !payload || !Array.isArray(payload.viewers)) {
          setFetchState({
            requestKey,
            viewers: [],
            totalViews: null,
            error: payload?.error?.message ?? 'Could not load viewers. Please try again.',
          });
          return;
        }

        setFetchState({
          requestKey,
          viewers: payload.viewers,
          totalViews: payload.totalViews,
          error: null,
        });
        onCountResolvedRef.current?.(storyId, payload.totalViews);
      } catch {
        if (!cancelled) {
          setFetchState({
            requestKey,
            viewers: [],
            totalViews: null,
            error: 'Network error while loading viewers. Please try again.',
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, reloadNonce, storyId]);

  if (!open) {
    return null;
  }

  const isLoading = !fetchState || fetchState.requestKey !== currentRequestKey;
  const viewers = isLoading ? [] : fetchState.viewers;
  const totalViews = isLoading ? null : fetchState.totalViews;
  const error = isLoading ? null : fetchState.error;

  return (
    <div
      role="region"
      aria-label="Story viewers"
      className="absolute inset-x-0 bottom-0 z-30 flex max-h-[72%] flex-col rounded-t-2xl border-t border-white/15 bg-zinc-950/95 text-white shadow-2xl backdrop-blur-md"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Eye className="size-4 text-white/80" aria-hidden="true" />
          <span>
            {totalViews !== null
              ? `${totalViews} ${totalViews === 1 ? 'viewer' : 'viewers'}`
              : 'Story viewers'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close viewers list"
          className="inline-flex size-9 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-white/70">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            <span>Loading viewers...</span>
          </div>
        ) : error ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-rose-300">{error}</p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setReloadNonce((prev) => prev + 1)}
              className="gap-1.5"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              Retry
            </Button>
          </div>
        ) : viewers.length === 0 ? (
          <p className="py-8 text-center text-sm text-white/65">
            No viewers yet. When people view this story, they&apos;ll appear here.
          </p>
        ) : (
          <ul className="space-y-2.5">
            {viewers.map((entry) => (
              <li key={entry.user.id}>
                <Link
                  href={`/u/${entry.user.username}`}
                  prefetch={false}
                  className="flex items-center justify-between gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-white/10"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar className="size-9 border border-white/15">
                      {entry.user.image ? (
                        <AvatarImage src={entry.user.image} alt={entry.user.name} />
                      ) : null}
                      <AvatarFallback>{getUserInitials(entry.user.name)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">{entry.user.name}</p>
                      <p className="truncate text-xs text-white/60">@{entry.user.username}</p>
                    </div>
                  </div>
                  <span className="shrink-0 text-xs text-white/60">
                    {formatPostTimestamp(entry.viewedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
