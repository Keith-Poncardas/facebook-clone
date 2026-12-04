'use client';

import * as React from 'react';
import * as AvatarPrimitive from '@radix-ui/react-avatar';
import type { StoryRingStatus } from '@repo/shared';
import { getUserInitials } from '@/lib/initials';
import { cn } from '@/lib/utils';

export type AvatarStoryRingTone = 'default' | 'on-media';

export interface AvatarProps extends React.ComponentProps<typeof AvatarPrimitive.Root> {
  storyRing?: StoryRingStatus;
  storyRingTone?: AvatarStoryRingTone;
}

const STORY_RING_CLASSES: Record<AvatarStoryRingTone, Record<StoryRingStatus, string>> = {
  default: {
    none: '',
    unseen: 'ring-2 ring-primary ring-offset-2 ring-offset-background',
    seen: 'ring-2 ring-muted-foreground/45 ring-offset-2 ring-offset-background',
  },
  'on-media': {
    none: '',
    unseen: 'ring-[2.5px] ring-primary ring-offset-2 ring-offset-black/40',
    seen: 'ring-2 ring-white/50 ring-offset-2 ring-offset-black/40',
  },
};

function Avatar({
  className,
  storyRing = 'none',
  storyRingTone = 'default',
  ...props
}: AvatarProps) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-story-ring={storyRing}
      className={cn(
        'relative flex size-10 shrink-0 overflow-hidden rounded-full bg-secondary',
        STORY_RING_CLASSES[storyRingTone][storyRing],
        className,
      )}
      {...props}
    />
  );
}

function AvatarImage({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn('aspect-square size-full object-cover', className)}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        'flex size-full items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary',
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarFallback, AvatarImage, getUserInitials };
