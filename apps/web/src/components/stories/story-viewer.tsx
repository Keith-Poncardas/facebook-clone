'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Heart,
  ImageOff,
  Loader2,
  Lock,
  Pause,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage, getUserInitials } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { formatPostTimestamp } from '@/lib/post-types';
import {
  type DeleteStoryResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
} from '@/lib/story-types';
import { cn } from '@/lib/utils';
import {
  getInitialStoryIndex,
  getStoryBackgroundPreset,
  STORY_DURATION_MS,
} from './story-preset-utils';
import { StoryViewersSheet } from './story-viewers-sheet';

const TIMER_TICK_MS = 50;
const HOLD_THRESHOLD_MS = 150;

export interface StoryViewerFooterContext {
  story: StoryItemDto;
  group: StoryGroupDto;
  isPaused: boolean;
  setPaused: (paused: boolean) => void;
}

export interface StoryViewerProps {
  groups: StoryGroupDto[];
  initialGroupIndex: number;
  initialStoryIndex?: number;
  onClose: () => void;
  onStoryViewed?: (storyId: string, authorId: string) => void;
  onStoryDeleted?: (storyId: string, authorId: string, activeCount: number) => void;
  renderFooter?: (context: StoryViewerFooterContext) => ReactNode;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function StoryViewer({
  groups,
  initialGroupIndex,
  initialStoryIndex,
  onClose,
  onStoryViewed,
  onStoryDeleted,
  renderFooter,
}: StoryViewerProps) {
  const clampedInitGroup = Math.max(0, Math.min(initialGroupIndex, Math.max(0, groups.length - 1)));
  const initGroup = groups[clampedInitGroup];
  const resolvedInitStory =
    typeof initialStoryIndex === 'number'
      ? Math.max(0, Math.min(initialStoryIndex, Math.max(0, (initGroup?.stories.length ?? 1) - 1)))
      : initGroup
        ? getInitialStoryIndex(initGroup)
        : 0;

  const [groupIndex, setGroupIndex] = useState(clampedInitGroup);
  const [storyIndex, setStoryIndex] = useState(resolvedInitStory);
  const [progress, setProgress] = useState<{ storyId: string | null; elapsedMs: number }>({
    storyId: initGroup?.stories[resolvedInitStory]?.id ?? null,
    elapsedMs: 0,
  });
  const [isManualPaused, setIsManualPaused] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [isTabHidden, setIsTabHidden] = useState(false);
  const [isViewersOpen, setIsViewersOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [failedImageId, setFailedImageId] = useState<string | null>(null);
  const [resolvedViewCounts, setResolvedViewCounts] = useState<Record<string, number>>({});

  const elapsedRef = useRef(0);
  const holdTimerRef = useRef<number | null>(null);
  const didHoldRef = useRef(false);
  const recordedStoryIdsRef = useRef<Set<string>>(new Set());

  const safeGroupIndex = groups.length > 0 ? Math.min(groupIndex, groups.length - 1) : 0;
  const currentGroup = groups[safeGroupIndex] ?? null;
  const safeStoryIndex =
    currentGroup && currentGroup.stories.length > 0
      ? Math.min(storyIndex, currentGroup.stories.length - 1)
      : 0;
  const currentStory = currentGroup?.stories[safeStoryIndex] ?? null;

  const canGoPrev = safeStoryIndex > 0 || safeGroupIndex > 0;
  const canGoNext =
    currentGroup !== null &&
    (safeStoryIndex < currentGroup.stories.length - 1 || safeGroupIndex < groups.length - 1);

  const isEffectivelyPaused =
    isManualPaused || isHolding || isTabHidden || isViewersOpen || isDeleteOpen || isDeleting;

  const resetProgress = useCallback(() => {
    elapsedRef.current = 0;
    setProgress({ storyId: null, elapsedMs: 0 });
  }, []);

  const goNext = useCallback(() => {
    if (!currentGroup) {
      onClose();
      return;
    }

    if (safeStoryIndex < currentGroup.stories.length - 1) {
      setStoryIndex(safeStoryIndex + 1);
      setIsViewersOpen(false);
      setIsDeleteOpen(false);
      setDeleteError(null);
      resetProgress();
      return;
    }

    if (safeGroupIndex < groups.length - 1) {
      const nextGroupIdx = safeGroupIndex + 1;
      const nextGroup = groups[nextGroupIdx];
      setGroupIndex(nextGroupIdx);
      setStoryIndex(nextGroup ? getInitialStoryIndex(nextGroup) : 0);
      setIsViewersOpen(false);
      setIsDeleteOpen(false);
      setDeleteError(null);
      resetProgress();
      return;
    }

    onClose();
  }, [currentGroup, groups, onClose, resetProgress, safeGroupIndex, safeStoryIndex]);

  const goPrev = useCallback(() => {
    if (!currentGroup) {
      return;
    }

    if (safeStoryIndex > 0) {
      setStoryIndex(safeStoryIndex - 1);
      setIsViewersOpen(false);
      setIsDeleteOpen(false);
      setDeleteError(null);
      resetProgress();
      return;
    }

    if (safeGroupIndex > 0) {
      const prevGroupIdx = safeGroupIndex - 1;
      const prevGroup = groups[prevGroupIdx];
      setGroupIndex(prevGroupIdx);
      setStoryIndex(prevGroup ? Math.max(0, prevGroup.stories.length - 1) : 0);
      setIsViewersOpen(false);
      setIsDeleteOpen(false);
      setDeleteError(null);
      resetProgress();
      return;
    }

    resetProgress();
  }, [currentGroup, groups, resetProgress, safeGroupIndex, safeStoryIndex]);

  const goNextRef = useRef(goNext);
  useEffect(() => {
    goNextRef.current = goNext;
  }, [goNext]);

  // Reset mutable clock ref when displayed story changes.
  useEffect(() => {
    elapsedRef.current = 0;
  }, [currentStory?.id]);

  // Auto-advance 5-second timer loop.
  useEffect(() => {
    if (!currentStory || isEffectivelyPaused) {
      return;
    }

    const activeStoryId = currentStory.id;
    const timerId = window.setInterval(() => {
      elapsedRef.current += TIMER_TICK_MS;
      if (elapsedRef.current >= STORY_DURATION_MS) {
        elapsedRef.current = 0;
        setProgress({ storyId: activeStoryId, elapsedMs: 0 });
        goNextRef.current();
      } else {
        setProgress({ storyId: activeStoryId, elapsedMs: elapsedRef.current });
      }
    }, TIMER_TICK_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [currentStory, isEffectivelyPaused]);

  // Lock background page scroll while overlay is mounted.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Pause automatically when browser tab is backgrounded.
  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsTabHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Keyboard navigation: ArrowLeft, ArrowRight, Space, Escape.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (isInteractiveTarget(event.target) && event.target instanceof HTMLElement) {
          event.target.blur();
          return;
        }
        if (isDeleteOpen) {
          if (!isDeleting) {
            setIsDeleteOpen(false);
            setDeleteError(null);
          }
          return;
        }
        if (isViewersOpen) {
          setIsViewersOpen(false);
          return;
        }
        onClose();
        return;
      }

      if (isDeleteOpen || isViewersOpen || isInteractiveTarget(event.target)) {
        return;
      }

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      } else if (event.key === ' ') {
        const target = event.target as HTMLElement | null;
        if (target?.tagName === 'BUTTON' || target?.tagName === 'A') {
          return;
        }
        event.preventDefault();
        setIsManualPaused((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [goNext, goPrev, isDeleteOpen, isDeleting, isViewersOpen, onClose]);

  // Record story view automatically (once per story ID per viewer mount).
  useEffect(() => {
    if (!currentStory || !currentGroup) {
      return;
    }

    const storyId = currentStory.id;
    const authorId = currentGroup.author.id;
    if (recordedStoryIdsRef.current.has(storyId)) {
      return;
    }
    recordedStoryIdsRef.current.add(storyId);

    void fetch(`/api/stories/${encodeURIComponent(storyId)}/view`, {
      method: 'POST',
    })
      .then((response) => {
        if (response.ok) {
          onStoryViewed?.(storyId, authorId);
        }
      })
      .catch(() => undefined);
  }, [currentGroup, currentStory, onStoryViewed]);

  // Clean up any pending hold timer on unmount.
  useEffect(() => {
    return () => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
      }
    };
  }, []);

  const handleStagePointerDown = useCallback(() => {
    if (isViewersOpen || isDeleteOpen) {
      return;
    }
    didHoldRef.current = false;
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
    }
    holdTimerRef.current = window.setTimeout(() => {
      didHoldRef.current = true;
      setIsHolding(true);
    }, HOLD_THRESHOLD_MS);
  }, [isDeleteOpen, isViewersOpen]);

  const handleStagePointerEnd = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    setIsHolding(false);
  }, []);

  const handleTapZoneClick = useCallback(
    (direction: 'prev' | 'next') => {
      if (didHoldRef.current) {
        didHoldRef.current = false;
        return;
      }
      if (direction === 'prev') {
        goPrev();
      } else {
        goNext();
      }
    },
    [goNext, goPrev],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!currentStory || !currentGroup || isDeleting) {
      return;
    }

    setIsDeleting(true);
    setDeleteError(null);

    try {
      const response = await fetch(`/api/stories/${encodeURIComponent(currentStory.id)}`, {
        method: 'DELETE',
      });
      const payload = (await response.json().catch(() => null)) as
        | (DeleteStoryResponseDto & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload?.deleted) {
        setDeleteError(payload?.error?.message ?? 'Could not delete story. Please try again.');
        return;
      }

      const deletedId = currentStory.id;
      const authorId = currentGroup.author.id;
      const wasLastStoryInGroup = currentGroup.stories.length <= 1;

      setIsDeleteOpen(false);
      setIsViewersOpen(false);
      resetProgress();
      onStoryDeleted?.(deletedId, authorId, payload.activeCount);

      if (wasLastStoryInGroup) {
        onClose();
      }
    } catch {
      setDeleteError('Network error while deleting story. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  }, [currentGroup, currentStory, isDeleting, onClose, onStoryDeleted, resetProgress]);

  const handleViewCountResolved = useCallback((storyId: string, totalViews: number) => {
    setResolvedViewCounts((prev) => ({ ...prev, [storyId]: totalViews }));
  }, []);

  const activeElapsedMs =
    currentStory && progress.storyId === currentStory.id ? progress.elapsedMs : 0;
  const progressPercent = Math.min(100, (activeElapsedMs / STORY_DURATION_MS) * 100);
  const textPreset =
    currentStory?.type === 'TEXT'
      ? getStoryBackgroundPreset(currentStory.backgroundStyle)
      : null;

  if (!currentGroup || !currentStory) {
    return null;
  }

  const displayedViewCount =
    resolvedViewCounts[currentStory.id] ?? currentStory.viewCount ?? 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${currentGroup.author.name}'s story`}
      data-testid="story-viewer"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 text-white select-none"
      onClick={onClose}
    >
      {/* Desktop top-right close button */}
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
        aria-label="Close story viewer"
        className="absolute right-4 top-4 z-40 hidden size-11 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:inline-flex"
      >
        <X className="size-5" aria-hidden="true" />
      </button>

      {/* Desktop previous group/story chevron */}
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          goPrev();
        }}
        disabled={!canGoPrev}
        aria-label="Previous story"
        className={cn(
          'mr-4 hidden size-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-all hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:inline-flex',
          !canGoPrev && 'pointer-events-none opacity-30',
        )}
      >
        <ChevronLeft className="size-6" aria-hidden="true" />
      </button>

      {/* Main responsive 9:16 portrait stage */}
      <div
        className="relative flex h-dvh w-full flex-col overflow-hidden bg-zinc-950 sm:aspect-[9/16] sm:h-[min(90dvh,780px)] sm:w-auto sm:max-w-[92vw] sm:rounded-2xl sm:shadow-2xl sm:ring-1 sm:ring-white/15"
        onClick={(event) => event.stopPropagation()}
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerEnd}
        onPointerCancel={handleStagePointerEnd}
        onPointerLeave={handleStagePointerEnd}
      >
        {/* Story Canvas */}
        <div className="relative flex flex-1 items-center justify-center overflow-hidden">
          {currentStory.type === 'IMAGE' ? (
            currentStory.imageUrl && failedImageId !== currentStory.id ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={currentStory.id}
                src={currentStory.imageUrl}
                alt={`Story by ${currentGroup.author.name}`}
                className="size-full object-contain bg-black"
                draggable={false}
                onError={() => setFailedImageId(currentStory.id)}
              />
            ) : (
              <div className="flex flex-col items-center gap-2 px-6 text-center text-white/75">
                <ImageOff className="size-8" aria-hidden="true" />
                <p className="text-sm">Image could not be loaded.</p>
              </div>
            )
          ) : (
            <div
              data-testid="story-text-canvas"
              data-background={currentStory.backgroundStyle ?? 'OCEAN_BLUE'}
              className={cn(
                'flex size-full items-center justify-center px-8 py-24 text-center',
                textPreset?.gradientClass,
              )}
            >
              <p className="max-w-full whitespace-pre-wrap break-words text-2xl font-bold leading-snug tracking-tight text-white drop-shadow-sm sm:text-3xl">
                {currentStory.textContent}
              </p>
            </div>
          )}

          {/* Subtle top scrim for header readability */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/75 via-black/35 to-transparent"
          />

          {/* Subtle bottom scrim for footer readability */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/75 via-black/30 to-transparent"
          />

          {/* Interactive left/right tap zones (disabled while sheets/dialogs are open) */}
          {!isViewersOpen && !isDeleteOpen ? (
            <div className="absolute inset-0 z-10 flex">
              <button
                type="button"
                aria-label="Previous story slide"
                className="h-full w-1/3 cursor-pointer bg-transparent focus:outline-none"
                onClick={() => handleTapZoneClick('prev')}
              />
              <button
                type="button"
                aria-label="Next story slide"
                className="h-full w-2/3 cursor-pointer bg-transparent focus:outline-none"
                onClick={() => handleTapZoneClick('next')}
              />
            </div>
          ) : null}
        </div>

        {/* Top Progress Bars & Author Header */}
        <div
          className="absolute inset-x-0 top-0 z-20 space-y-2.5 px-3 pb-2 pt-3"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {/* Segmented progress indicator */}
          <div
            className="flex items-center gap-1"
            role="group"
            aria-label={`Story ${safeStoryIndex + 1} of ${currentGroup.stories.length}`}
          >
            {currentGroup.stories.map((story, idx) => {
              const fillWidth =
                idx < safeStoryIndex
                  ? 100
                  : idx === safeStoryIndex
                    ? progressPercent
                    : 0;
              return (
                <div
                  key={story.id}
                  data-testid="story-progress-segment"
                  className="h-1 flex-1 overflow-hidden rounded-full bg-white/30"
                >
                  <div
                    className="h-full rounded-full bg-white transition-[width] duration-75 ease-linear motion-reduce:transition-none"
                    style={{ width: `${fillWidth}%` }}
                  />
                </div>
              );
            })}
          </div>

          {/* Author Info & Action Controls */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                href={`/u/${currentGroup.author.username}`}
                prefetch={false}
                onClick={onClose}
                className="flex min-w-0 items-center gap-2.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Avatar className="size-9 border border-white/30">
                  {currentGroup.author.image ? (
                    <AvatarImage
                      src={currentGroup.author.image}
                      alt={currentGroup.author.name}
                    />
                  ) : null}
                  <AvatarFallback>{getUserInitials(currentGroup.author.name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-white drop-shadow-sm">
                      {currentGroup.author.name}
                    </span>
                    <span className="shrink-0 text-xs text-white/75">
                      {formatPostTimestamp(currentStory.createdAt)}
                    </span>
                  </div>
                  {currentStory.visibility === 'PRIVATE' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-white/80">
                      <Lock className="size-3" aria-hidden="true" />
                      Only you
                    </span>
                  ) : null}
                </div>
              </Link>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setIsManualPaused((prev) => !prev)}
                aria-label={isManualPaused ? 'Resume story' : 'Pause story'}
                aria-pressed={isManualPaused}
                className="inline-flex size-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                {isManualPaused ? (
                  <Play className="size-4 fill-current" aria-hidden="true" />
                ) : (
                  <Pause className="size-4 fill-current" aria-hidden="true" />
                )}
              </button>

              {currentGroup.isOwn ? (
                <button
                  type="button"
                  onClick={() => {
                    setDeleteError(null);
                    setIsDeleteOpen(true);
                  }}
                  aria-label="Delete story"
                  className="inline-flex size-10 items-center justify-center rounded-full text-white transition-colors hover:bg-rose-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </button>
              ) : null}

              {/* Mobile close button inside header */}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close viewer"
                className="inline-flex size-10 items-center justify-center rounded-full text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:hidden"
              >
                <X className="size-5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Footer Area (Author viewers trigger OR FEAT-003 extension slot) */}
        <div
          className="absolute inset-x-0 bottom-0 z-20 px-4 pb-4 pt-2"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {currentGroup.isOwn ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsViewersOpen(true)}
                aria-label={`Viewers: ${displayedViewCount}`}
                className="inline-flex items-center gap-2 rounded-full bg-black/50 px-3.5 py-2 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Eye className="size-4" aria-hidden="true" />
                <span>
                  {displayedViewCount}{' '}
                  {displayedViewCount === 1 ? 'viewer' : 'viewers'}
                </span>
              </button>

              {currentStory.heartCount > 0 ? (
                <span
                  data-testid="own-story-heart-count"
                  aria-label={`${currentStory.heartCount} ${currentStory.heartCount === 1 ? 'heart' : 'hearts'}`}
                  className="inline-flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-2 text-xs font-medium text-white backdrop-blur-sm"
                >
                  <Heart className="size-3.5 fill-rose-500 text-rose-500" aria-hidden="true" />
                  <span className="tabular-nums">{currentStory.heartCount}</span>
                </span>
              ) : null}
            </div>
          ) : renderFooter ? (
            renderFooter({
              story: currentStory,
              group: currentGroup,
              isPaused: isEffectivelyPaused,
              setPaused: setIsManualPaused,
            })
          ) : null}
        </div>

        {/* Author Viewers Sheet */}
        {currentGroup.isOwn ? (
          <StoryViewersSheet
            storyId={currentStory.id}
            open={isViewersOpen}
            onClose={() => setIsViewersOpen(false)}
            onCountResolved={handleViewCountResolved}
          />
        ) : null}

        {/* Author Delete Confirmation Overlay */}
        {isDeleteOpen ? (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="story-delete-title"
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/75 p-5 backdrop-blur-sm"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="w-full max-w-xs space-y-4 rounded-2xl border border-white/15 bg-zinc-900 p-5 text-white shadow-2xl">
              <div className="space-y-1.5">
                <h2 id="story-delete-title" className="text-base font-semibold">
                  Delete this story?
                </h2>
                <p className="text-xs leading-relaxed text-white/75">
                  This cannot be undone and will immediately free up one of your 3 active story
                  slots.
                </p>
              </div>

              {deleteError ? (
                <p role="alert" className="rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                  {deleteError}
                </p>
              ) : null}

              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isDeleting}
                  onClick={() => {
                    setIsDeleteOpen(false);
                    setDeleteError(null);
                  }}
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={isDeleting}
                  onClick={() => void handleConfirmDelete()}
                  className="gap-1.5"
                >
                  {isDeleting ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      Deleting...
                    </>
                  ) : (
                    'Delete story'
                  )}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Desktop next group/story chevron */}
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          goNext();
        }}
        disabled={!canGoNext}
        aria-label="Next story"
        className={cn(
          'ml-4 hidden size-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-all hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:inline-flex',
          !canGoNext && 'pointer-events-none opacity-30',
        )}
      >
        <ChevronRight className="size-6" aria-hidden="true" />
      </button>
    </div>
  );
}
