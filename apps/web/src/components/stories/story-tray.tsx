'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage, getUserInitials } from '@/components/ui/avatar';
import {
  type StoryAuthorDto,
  type StoryFeedResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
} from '@/lib/story-types';
import { cn } from '@/lib/utils';
import { StoryCreatorDialog } from './story-creator-dialog';
import { StoryInteractionFooter } from './story-interaction-footer';
import {
  applyStoryCreatedToFeed,
  applyStoryDeletedToFeed,
  applyStoryHeartedToFeed,
  applyStoryViewedToFeed,
  getStoryBackgroundPreset,
  getStoryPreviewItem,
} from './story-preset-utils';
import { StoryViewer } from './story-viewer';

export interface StoryTrayProps {
  currentUser: StoryAuthorDto;
  initialFeed: StoryFeedResponseDto;
}

function StoryCardThumbnail({ group }: { group: StoryGroupDto }) {
  const preview = getStoryPreviewItem(group);
  if (!preview) {
    return <div className="size-full bg-muted" />;
  }

  if (preview.type === 'IMAGE' && preview.imageUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={preview.imageUrl}
        alt={`${group.author.name}'s story preview`}
        className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none"
        draggable={false}
      />
    );
  }

  const preset = getStoryBackgroundPreset(preview.backgroundStyle);
  return (
    <div
      className={cn(
        'flex size-full items-center justify-center px-2.5 py-10 text-center transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none',
        preset.gradientClass,
      )}
    >
      <p className="line-clamp-5 break-words text-[11px] font-bold leading-snug text-white drop-shadow-xs">
        {preview.textContent}
      </p>
    </div>
  );
}

export function StoryTray({ currentUser, initialFeed }: StoryTrayProps) {
  const [feed, setFeed] = useState<StoryFeedResponseDto>(initialFeed);
  const [isCreatorOpen, setIsCreatorOpen] = useState(false);
  const [viewerGroupIndex, setViewerGroupIndex] = useState<number | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const railRef = useRef<HTMLDivElement | null>(null);

  const viewerGroups = useMemo(() => {
    const list: StoryGroupDto[] = [];
    if (feed.ownGroup && feed.ownGroup.stories.length > 0) {
      list.push(feed.ownGroup);
    }
    for (const group of feed.groups) {
      if (group.stories.length > 0) {
        list.push(group);
      }
    }
    return list;
  }, [feed.groups, feed.ownGroup]);

  const updateScrollButtons = useCallback(() => {
    const rail = railRef.current;
    if (!rail) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScrollLeft = rail.scrollWidth - rail.clientWidth;
    setCanScrollLeft(rail.scrollLeft > 8);
    setCanScrollRight(maxScrollLeft - rail.scrollLeft > 8);
  }, []);

  useEffect(() => {
    updateScrollButtons();
    const handleResize = () => updateScrollButtons();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [updateScrollButtons, viewerGroups.length]);

  const scrollRailBy = useCallback((direction: 'left' | 'right') => {
    const rail = railRef.current;
    if (!rail) {
      return;
    }
    const delta = Math.max(240, Math.round(rail.clientWidth * 0.7));
    rail.scrollBy({
      left: direction === 'right' ? delta : -delta,
      behavior: 'smooth',
    });
  }, []);

  const handleStoryCreated = useCallback(
    (story: StoryItemDto, activeCount: number) => {
      setFeed((prev) => applyStoryCreatedToFeed(prev, currentUser, story, activeCount));
    },
    [currentUser],
  );

  const handleStoryViewed = useCallback((storyId: string, authorId: string) => {
    setFeed((prev) => applyStoryViewedToFeed(prev, storyId, authorId));
  }, []);

  const handleStoryDeleted = useCallback(
    (storyId: string, authorId: string, activeCount: number) => {
      setFeed((prev) => applyStoryDeletedToFeed(prev, storyId, authorId, activeCount));
    },
    [],
  );

  const handleStoryHearted = useCallback(
    (storyId: string, authorId: string, hearted: boolean, heartCount: number) => {
      setFeed((prev) => applyStoryHeartedToFeed(prev, storyId, authorId, hearted, heartCount));
    },
    [],
  );

  const handleOpenOwnStories = useCallback(() => {
    if (feed.ownGroup && feed.ownGroup.stories.length > 0) {
      setViewerGroupIndex(0);
    }
  }, [feed.ownGroup]);

  const isAtCap = feed.ownActiveCount >= feed.maxActiveStories;
  const hasOwnGroup = Boolean(feed.ownGroup && feed.ownGroup.stories.length > 0);

  return (
    <section
      aria-label="Stories"
      data-testid="story-tray"
      className="relative"
    >
      <div
        ref={railRef}
        onScroll={updateScrollButtons}
        className="flex items-stretch gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* Card 1: Create story (reference layout) */}
        <button
          type="button"
          onClick={() => setIsCreatorOpen(true)}
          aria-label={
            isAtCap
              ? `Create story (${feed.ownActiveCount} of ${feed.maxActiveStories} active stories limit reached)`
              : 'Create story'
          }
          data-testid="create-story-card"
          className="group relative flex h-48 w-28 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-left shadow-xs transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-52 sm:w-[7.5rem]"
        >
          {/* Upper ~70% user photo / initials backdrop */}
          <div className="relative h-[68%] w-full overflow-hidden bg-secondary">
            {currentUser.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={currentUser.image}
                alt=""
                className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none"
                draggable={false}
              />
            ) : (
              <div className="flex size-full items-center justify-center bg-gradient-to-br from-primary/25 via-primary/15 to-secondary text-xl font-bold text-primary">
                {getUserInitials(currentUser.name)}
              </div>
            )}
            {isAtCap ? (
              <span className="absolute right-1.5 top-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {feed.ownActiveCount}/{feed.maxActiveStories}
              </span>
            ) : null}
          </div>

          {/* Centered overlapping primary '+' button */}
          <span
            aria-hidden="true"
            className="absolute left-1/2 top-[68%] flex size-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm ring-4 ring-card transition-transform group-hover:scale-105 motion-reduce:transition-none"
          >
            <Plus className="size-5 stroke-[2.5]" />
          </span>

          {/* Lower ~32% label */}
          <div className="flex flex-1 items-end justify-center px-2 pb-2.5 pt-4">
            <span className="text-center text-xs font-semibold leading-tight text-card-foreground">
              Create story
            </span>
          </div>
        </button>

        {/* Card 2: Your story (only when user has >= 1 active story) */}
        {hasOwnGroup && feed.ownGroup ? (
          <button
            type="button"
            onClick={() => setViewerGroupIndex(0)}
            aria-label={`View your story (${feed.ownGroup.stories.length} active)`}
            data-testid="own-story-card"
            data-ring={feed.ownGroup.hasUnseen ? 'unseen' : 'seen'}
            className="group relative h-48 w-28 shrink-0 overflow-hidden rounded-xl border border-border bg-zinc-900 text-left shadow-xs transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-52 sm:w-[7.5rem]"
          >
            <StoryCardThumbnail group={feed.ownGroup} />

            {/* Subtle dark scrim for text contrast */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/75"
            />

            {/* Top-left circular avatar with story ring */}
            <div className="absolute left-2.5 top-2.5">
              <Avatar
                className={cn(
                  'size-9 ring-offset-2 ring-offset-black/40',
                  feed.ownGroup.hasUnseen
                    ? 'ring-2 ring-primary'
                    : 'ring-2 ring-white/50',
                )}
              >
                {feed.ownGroup.author.image ? (
                  <AvatarImage
                    src={feed.ownGroup.author.image}
                    alt={feed.ownGroup.author.name}
                  />
                ) : null}
                <AvatarFallback>{getUserInitials(feed.ownGroup.author.name)}</AvatarFallback>
              </Avatar>
            </div>

            {feed.ownGroup.stories.length > 1 ? (
              <span className="absolute right-2 top-2 rounded-full bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                {feed.ownGroup.stories.length}
              </span>
            ) : null}

            <span className="absolute inset-x-2.5 bottom-2.5 line-clamp-2 text-xs font-semibold leading-tight text-white drop-shadow-xs">
              Your story
            </span>
          </button>
        ) : null}

        {/* Subsequent Cards: Other users' grouped stories */}
        {feed.groups.map((group, idx) => {
          const viewerIdx = hasOwnGroup ? idx + 1 : idx;
          return (
            <button
              key={group.author.id}
              type="button"
              onClick={() => setViewerGroupIndex(viewerIdx)}
              aria-label={`View ${group.author.name}'s story${group.hasUnseen ? ' (unseen)' : ''}`}
              data-testid={`story-card-${group.author.username}`}
              data-ring={group.hasUnseen ? 'unseen' : 'seen'}
              className="group relative h-48 w-28 shrink-0 overflow-hidden rounded-xl border border-border bg-zinc-900 text-left shadow-xs transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-52 sm:w-[7.5rem]"
            >
              <StoryCardThumbnail group={group} />

              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/75"
              />

              {/* Top-left author avatar with blue/primary unseen ring or muted seen ring */}
              <div className="absolute left-2.5 top-2.5">
                <Avatar
                  className={cn(
                    'size-9 ring-offset-2 ring-offset-black/40',
                    group.hasUnseen
                      ? 'ring-[2.5px] ring-primary'
                      : 'ring-2 ring-white/45',
                  )}
                >
                  {group.author.image ? (
                    <AvatarImage src={group.author.image} alt={group.author.name} />
                  ) : null}
                  <AvatarFallback>{getUserInitials(group.author.name)}</AvatarFallback>
                </Avatar>
              </div>

              {group.stories.length > 1 ? (
                <span className="absolute right-2 top-2 rounded-full bg-black/65 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {group.stories.length}
                </span>
              ) : null}

              <span className="absolute inset-x-2.5 bottom-2.5 line-clamp-2 text-xs font-semibold leading-tight text-white drop-shadow-xs">
                {group.author.name}
              </span>
            </button>
          );
        })}

        {/* Clean subtle empty prompt when no active stories exist yet */}
        {!hasOwnGroup && feed.groups.length === 0 ? (
          <div className="flex h-48 min-w-44 flex-1 items-center justify-center rounded-xl border border-dashed border-border/80 bg-card/50 px-5 text-center sm:h-52">
            <div className="max-w-xs space-y-1">
              <p className="text-sm font-medium text-foreground">No active stories yet</p>
              <p className="text-xs text-muted-foreground">
                Share a photo or text story to kick off your day. Stories expire after 24 hours.
              </p>
            </div>
          </div>
        ) : null}
      </div>

      {/* Desktop floating horizontal scroll chevrons */}
      {canScrollLeft ? (
        <button
          type="button"
          onClick={() => scrollRailBy('left')}
          aria-label="Scroll stories left"
          className="absolute left-2 top-1/2 z-10 hidden size-10 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/95 text-foreground shadow-md backdrop-blur-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
        >
          <ChevronLeft className="size-5" aria-hidden="true" />
        </button>
      ) : null}

      {canScrollRight ? (
        <button
          type="button"
          onClick={() => scrollRailBy('right')}
          aria-label="Scroll stories right"
          className="absolute right-2 top-1/2 z-10 hidden size-10 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/95 text-foreground shadow-md backdrop-blur-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
        >
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
      ) : null}

      <StoryCreatorDialog
        open={isCreatorOpen}
        onOpenChange={setIsCreatorOpen}
        ownActiveCount={feed.ownActiveCount}
        maxActiveStories={feed.maxActiveStories}
        hasOwnStories={hasOwnGroup}
        onStoryCreated={handleStoryCreated}
        onOpenOwnStories={handleOpenOwnStories}
      />

      {viewerGroupIndex !== null && viewerGroups.length > 0 ? (
        <StoryViewer
          groups={viewerGroups}
          initialGroupIndex={viewerGroupIndex}
          onClose={() => setViewerGroupIndex(null)}
          onStoryViewed={handleStoryViewed}
          onStoryDeleted={handleStoryDeleted}
          renderFooter={({ story, group, setPaused }) => (
            <StoryInteractionFooter
              key={story.id}
              story={story}
              author={group.author}
              setPaused={setPaused}
              onStoryHearted={handleStoryHearted}
              onCloseViewer={() => setViewerGroupIndex(null)}
            />
          )}
        />
      ) : null}
    </section>
  );
}
