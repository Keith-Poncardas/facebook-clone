'use client';

import Link from 'next/link';
import { Lock } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { getUserInitials } from '@/lib/initials';
import { formatPostTimestamp, type SharedPostState } from '@/lib/post-types';
import { PostPhotoGrid } from './post-photo-grid';

export interface SharedPostEmbedProps {
  sharedPost: SharedPostState;
}

export function SharedPostEmbed({ sharedPost }: SharedPostEmbedProps) {
  if (sharedPost.status === 'UNAVAILABLE') {
    return (
      <div
        data-testid="shared-post-unavailable"
        className="flex items-start gap-3 rounded-xl border border-border bg-muted/50 p-4 text-muted-foreground"
      >
        <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-muted-foreground">
          <Lock className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold text-foreground">Post unavailable</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            This post was deleted or its visibility was changed.
          </p>
        </div>
      </div>
    );
  }

  const original = sharedPost.post;
  const initials = getUserInitials(original.author.name, original.author.username);
  const timestampLabel = formatPostTimestamp(original.createdAt);
  const originalHref = `/posts/${original.id}`;

  return (
    <div
      data-testid={`shared-post-embed-${original.id}`}
      className="space-y-3 rounded-xl border border-border bg-secondary/20 p-3.5"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Link
          href={`/u/${original.author.username}`}
          className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Avatar className="size-8">
            {original.author.image ? (
              <AvatarImage src={original.author.image} alt={original.author.name} />
            ) : null}
            <AvatarFallback className="text-xs">{initials}</AvatarFallback>
          </Avatar>
        </Link>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <Link
              href={`/u/${original.author.username}`}
              className="truncate text-sm font-semibold text-foreground hover:underline"
            >
              {original.author.name}
            </Link>
            <span className="truncate text-xs text-muted-foreground">
              @{original.author.username}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <Link href={originalHref} className="hover:underline">
              <time dateTime={original.createdAt}>{timestampLabel}</time>
            </Link>
            {original.editedAt ? <span className="text-[11px]">· Edited</span> : null}
          </div>
        </div>
      </div>

      {original.content ? (
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
          {original.content}
        </p>
      ) : null}

      {original.media.length > 0 ? (
        <PostPhotoGrid media={original.media} authorName={original.author.name} />
      ) : null}
    </div>
  );
}
