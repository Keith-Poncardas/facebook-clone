'use client';

import * as React from 'react';
import { Clock, EyeOff, ImageOff } from 'lucide-react';
import Link from 'next/link';
import { getStoryBackgroundPreset } from '@/components/stories/story-preset-utils';
import { type MessageStorySnapshotDto } from '@/lib/messaging-types';
import { cn } from '@/lib/utils';

export interface StorySnapshotCardProps {
  snapshot: MessageStorySnapshotDto;
  isOwn: boolean;
  currentUserId: string;
  messageId: string;
}

function formatSnapshotContextLabel(
  snapshot: MessageStorySnapshotDto,
  isOwn: boolean,
  currentUserId: string,
): string {
  if (isOwn) {
    return snapshot.authorName
      ? `You replied to ${snapshot.authorName}'s story`
      : 'You replied to a story';
  }
  if (snapshot.authorId && snapshot.authorId === currentUserId) {
    return 'Replied to your story';
  }
  return 'Replied to a story';
}

/**
 * Native Messenger-style Story Snapshot preview attached directly to a story reply message.
 * - `available`: compact 9:16 clickable preview linking to `/stories/[storyId]`
 * - `expired`: non-clickable muted card reading `"Story expired"`
 * - `unavailable`: non-clickable muted card reading `"Story unavailable"`
 */
export function StorySnapshotCard({
  snapshot,
  isOwn,
  currentUserId,
  messageId,
}: StorySnapshotCardProps) {
  const [imageFailed, setImageFailed] = React.useState(false);
  const contextLabel = formatSnapshotContextLabel(snapshot, isOwn, currentUserId);

  return (
    <div
      data-testid={`story-snapshot-${messageId}`}
      data-snapshot-status={snapshot.status}
      className={cn(
        'mb-1.5 flex flex-col gap-1',
        isOwn ? 'items-end' : 'items-start',
      )}
    >
      <span className="px-0.5 text-[11px] font-medium text-muted-foreground">
        {contextLabel}
      </span>

      <div
        className={cn(
          'flex items-stretch gap-2',
          isOwn ? 'flex-row-reverse' : 'flex-row',
        )}
      >
        {/* Subtle Messenger vertical reply rail */}
        <span
          aria-hidden="true"
          className="my-1 w-[3px] shrink-0 rounded-full bg-border"
        />

        {snapshot.status === 'available' && snapshot.storyId ? (
          <Link
            href={`/stories/${encodeURIComponent(snapshot.storyId)}`}
            prefetch={false}
            data-testid={`story-snapshot-link-${messageId}`}
            aria-label={
              snapshot.authorName
                ? `View ${snapshot.authorName}'s story`
                : 'View original story'
            }
            className="group relative block aspect-[9/16] w-24 overflow-hidden rounded-xl border border-border/70 bg-zinc-900 shadow-xs transition-transform hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-28"
          >
            {snapshot.type === 'IMAGE' ? (
              snapshot.imageUrl && !imageFailed ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={snapshot.imageUrl}
                  alt={
                    snapshot.authorName
                      ? `${snapshot.authorName}'s story preview`
                      : 'Story preview'
                  }
                  className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none"
                  draggable={false}
                  onError={() => setImageFailed(true)}
                />
              ) : (
                <div className="flex size-full flex-col items-center justify-center gap-1 bg-zinc-900 px-2 text-center text-white/70">
                  <ImageOff className="size-4" aria-hidden="true" />
                  <span className="text-[10px]">Story photo</span>
                </div>
              )
            ) : (
              <div
                className={cn(
                  'flex size-full items-center justify-center px-2.5 py-3 text-center',
                  getStoryBackgroundPreset(snapshot.backgroundStyle).gradientClass,
                )}
              >
                <p className="line-clamp-5 break-words text-[11px] font-bold leading-snug text-white drop-shadow-xs">
                  {snapshot.textContent}
                </p>
              </div>
            )}

            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
            />
            <span className="pointer-events-none absolute inset-x-2 bottom-1.5 truncate text-[10px] font-semibold text-white/95 drop-shadow-xs">
              View story
            </span>
          </Link>
        ) : snapshot.status === 'expired' ? (
          <div
            data-testid={`story-snapshot-expired-${messageId}`}
            className="inline-flex items-center gap-2 rounded-xl border border-border/80 bg-muted/70 px-3 py-2.5 text-xs font-medium text-muted-foreground"
          >
            <Clock className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Story expired</span>
          </div>
        ) : (
          <div
            data-testid={`story-snapshot-unavailable-${messageId}`}
            className="inline-flex items-center gap-2 rounded-xl border border-border/80 bg-muted/70 px-3 py-2.5 text-xs font-medium text-muted-foreground"
          >
            <EyeOff className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Story unavailable</span>
          </div>
        )}
      </div>
    </div>
  );
}
