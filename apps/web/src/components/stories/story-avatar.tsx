'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import type { StoryRingStatus } from '@repo/shared';
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
  type AvatarStoryRingTone,
  getUserInitials,
} from '@/components/ui/avatar';
import { type StoryGroupDto, type UserStoriesResponseDto } from '@/lib/story-types';
import { cn } from '@/lib/utils';
import { StoryInteractionFooter } from './story-interaction-footer';
import { StoryViewer } from './story-viewer';

export interface StoryAvatarUser {
  id?: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface StoryAvatarProps {
  user: StoryAvatarUser;
  storyRing?: StoryRingStatus;
  storyRingTone?: AvatarStoryRingTone;
  className?: string;
  avatarClassName?: string;
  fallbackClassName?: string;
  href?: string;
  interactive?: boolean;
  testId?: string;
  onStoryRingChange?: (next: StoryRingStatus) => void;
}

/**
 * Renders `<Avatar storyRing={...} />` and, when `interactive` is true and the target
 * user has an active accessible story (`'unseen' | 'seen'`), turns the avatar into an
 * accessible button that opens that user's active story slideshow overlay in-place.
 *
 * When `storyRing === 'none'` (or unauthenticated / non-interactive), falls back cleanly
 * to a standard `<Link href={href}>` (when `href` is provided) or plain `<Avatar />`.
 */
export function StoryAvatar({
  user,
  storyRing,
  storyRingTone = 'default',
  className,
  avatarClassName,
  fallbackClassName,
  href,
  interactive = true,
  testId,
  onStoryRingChange,
}: StoryAvatarProps) {
  const propRing: StoryRingStatus = storyRing ?? user.storyRing ?? 'none';
  const ringSourceKey = `${user.username}:${propRing}`;
  const [ringOverride, setRingOverride] = useState<{
    key: string;
    status: StoryRingStatus;
  } | null>(null);
  const [activeGroup, setActiveGroup] = useState<StoryGroupDto | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const effectiveRing: StoryRingStatus =
    ringOverride?.key === ringSourceKey ? ringOverride.status : propRing;

  const updateLocalRing = useCallback(
    (next: StoryRingStatus) => {
      setRingOverride({ key: ringSourceKey, status: next });
      onStoryRingChange?.(next);
    },
    [onStoryRingChange, ringSourceKey],
  );

  const handleOpenStory = useCallback(async () => {
    if (isLoading || effectiveRing === 'none') {
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch(`/api/stories/users/${encodeURIComponent(user.username)}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });

      if (!response.ok) {
        if (
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404 ||
          response.status === 410
        ) {
          updateLocalRing('none');
        }
        return;
      }

      const data = (await response.json()) as UserStoriesResponseDto;
      if (!data.group || data.group.stories.length === 0) {
        updateLocalRing('none');
        return;
      }

      setActiveGroup(data.group);
    } catch {
      // Transient network errors leave the ring intact so the user can retry.
    } finally {
      setIsLoading(false);
    }
  }, [effectiveRing, isLoading, updateLocalRing, user.username]);

  const handleStoryViewed = useCallback(
    (storyId: string) => {
      if (!activeGroup) {
        return;
      }
      const nextStories = activeGroup.stories.map((story) =>
        story.id === storyId ? { ...story, hasViewed: true } : story,
      );
      const nextHasUnseen = nextStories.some((story) => !story.hasViewed);
      setActiveGroup({
        ...activeGroup,
        stories: nextStories,
        hasUnseen: nextHasUnseen,
      });

      if (!nextHasUnseen) {
        updateLocalRing('seen');
      }
    },
    [activeGroup, updateLocalRing],
  );

  const handleStoryDeleted = useCallback(
    (storyId: string) => {
      if (!activeGroup) {
        return;
      }
      const nextStories = activeGroup.stories.filter((story) => story.id !== storyId);
      if (nextStories.length === 0) {
        setActiveGroup(null);
        updateLocalRing('none');
        return;
      }
      const remainingHasUnseen = nextStories.some((story) => !story.hasViewed);
      setActiveGroup({
        ...activeGroup,
        stories: nextStories,
        hasUnseen: remainingHasUnseen,
      });
      updateLocalRing(remainingHasUnseen ? 'unseen' : 'seen');
    },
    [activeGroup, updateLocalRing],
  );

  const handleCloseViewer = useCallback(() => {
    setActiveGroup(null);
  }, []);

  const handleStoryHearted = useCallback(
    (storyId: string, _authorId: string, hearted: boolean, heartCount: number) => {
      setActiveGroup((prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          stories: prev.stories.map((story) =>
            story.id === storyId
              ? { ...story, viewerHasHearted: hearted, heartCount }
              : story,
          ),
        };
      });
    },
    [],
  );

  const initials = getUserInitials(user.name, user.username);
  const avatarElement = (
    <Avatar
      storyRing={effectiveRing}
      storyRingTone={storyRingTone}
      className={avatarClassName}
      data-testid={!interactive || effectiveRing === 'none' ? testId : undefined}
    >
      {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
      <AvatarFallback className={fallbackClassName}>{initials}</AvatarFallback>
    </Avatar>
  );

  const canTriggerStory = interactive && effectiveRing !== 'none';

  return (
    <>
      {canTriggerStory ? (
        <button
          type="button"
          onClick={() => void handleOpenStory()}
          disabled={isLoading}
          aria-label={`View ${user.name}'s story${effectiveRing === 'unseen' ? ' (unseen)' : ''}`}
          aria-busy={isLoading || undefined}
          data-testid={testId}
          data-story-ring={effectiveRing}
          className={cn(
            'inline-flex shrink-0 cursor-pointer rounded-full transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-75 motion-reduce:transition-none',
            className,
          )}
        >
          {avatarElement}
        </button>
      ) : href ? (
        <Link
          href={href}
          className={cn(
            'inline-flex shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
        >
          {avatarElement}
        </Link>
      ) : (
        <span className={cn('inline-flex shrink-0 rounded-full', className)}>{avatarElement}</span>
      )}

      {activeGroup ? (
        <StoryViewer
          groups={[activeGroup]}
          initialGroupIndex={0}
          onClose={handleCloseViewer}
          onStoryViewed={(storyId) => handleStoryViewed(storyId)}
          onStoryDeleted={(storyId) => handleStoryDeleted(storyId)}
          renderFooter={({ story, group, setPaused }) => (
            <StoryInteractionFooter
              key={story.id}
              story={story}
              author={group.author}
              setPaused={setPaused}
              onStoryHearted={handleStoryHearted}
              onCloseViewer={handleCloseViewer}
            />
          )}
        />
      ) : null}
    </>
  );
}
