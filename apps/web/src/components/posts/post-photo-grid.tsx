'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { type PostMediaDto } from '@/lib/post-types';
import { cn } from '@/lib/utils';

export interface PostPhotoGridProps {
  media: readonly PostMediaDto[];
  authorName: string;
}

export function PostPhotoGrid({ media, authorName }: PostPhotoGridProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const count = media.length;

  const openAt = useCallback((index: number) => {
    setActiveIndex(index);
  }, []);

  const closeLightbox = useCallback(() => {
    setActiveIndex(null);
  }, []);

  const showPrev = useCallback(() => {
    setActiveIndex((prev) => {
      if (prev === null || count <= 1) return prev;
      return (prev - 1 + count) % count;
    });
  }, [count]);

  const showNext = useCallback(() => {
    setActiveIndex((prev) => {
      if (prev === null || count <= 1) return prev;
      return (prev + 1) % count;
    });
  }, [count]);

  useEffect(() => {
    if (activeIndex === null) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showPrev();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showNext();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, showNext, showPrev]);

  if (count === 0) {
    return null;
  }

  const activeMedia = activeIndex !== null ? media[activeIndex] ?? null : null;

  return (
    <>
      <div
        data-testid="post-photo-grid"
        data-count={count}
        className={cn(
          'grid gap-1 overflow-hidden rounded-lg border border-border bg-secondary/40',
          count === 1 && 'grid-cols-1',
          count === 2 && 'grid-cols-2',
          count === 3 && 'grid-cols-2 sm:grid-rows-2',
          count >= 4 && 'grid-cols-2',
        )}
      >
        {media.slice(0, 4).map((item, index) => {
          const isSingle = count === 1;
          const isThreeHero = count === 3 && index === 0;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => openAt(index)}
              aria-label={`View photo ${index + 1} of ${count} from ${authorName}`}
              className={cn(
                'group relative block w-full overflow-hidden bg-muted text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                isSingle && 'max-h-[32rem]',
                count === 2 && 'aspect-[4/3]',
                isThreeHero && 'col-span-2 aspect-[16/10] sm:col-span-1 sm:row-span-2 sm:aspect-auto sm:h-full',
                count === 3 && index > 0 && 'aspect-[4/3]',
                count >= 4 && 'aspect-[4/3]',
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.secureUrl}
                alt={`Post photo ${index + 1} by ${authorName}`}
                loading="lazy"
                className={cn(
                  'h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none',
                  isSingle && 'max-h-[32rem] object-contain sm:object-cover',
                )}
              />
            </button>
          );
        })}
      </div>

      <Dialog open={activeIndex !== null} onOpenChange={(open) => !open && closeLightbox()}>
        <DialogContent
          className="max-w-4xl border-border/80 bg-background/95 p-3 sm:p-5"
          aria-describedby="lightbox-description"
        >
          <DialogHeader className="pr-10">
            <DialogTitle className="text-base">
              Photo {activeIndex !== null ? activeIndex + 1 : 1} of {count}
            </DialogTitle>
            <DialogDescription id="lightbox-description">
              Posted by {authorName}
            </DialogDescription>
          </DialogHeader>

          {activeMedia ? (
            <div className="relative flex min-h-[16rem] items-center justify-center overflow-hidden rounded-lg bg-black/90">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={activeMedia.secureUrl}
                alt={`Full-size photo ${(activeIndex ?? 0) + 1} of ${count} by ${authorName}`}
                className="max-h-[75vh] w-auto max-w-full object-contain"
              />

              {count > 1 ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    onClick={showPrev}
                    aria-label="Previous photo"
                    className="absolute left-2 top-1/2 size-11 -translate-y-1/2 rounded-full bg-background/85 shadow-md hover:bg-background"
                  >
                    <ChevronLeft className="size-5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    onClick={showNext}
                    aria-label="Next photo"
                    className="absolute right-2 top-1/2 size-11 -translate-y-1/2 rounded-full bg-background/85 shadow-md hover:bg-background"
                  >
                    <ChevronRight className="size-5" aria-hidden="true" />
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
