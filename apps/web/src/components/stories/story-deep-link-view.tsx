'use client';

import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'nextjs-toploader/app';
import { type StoryGroupDto } from '@/lib/story-types';
import { StoryInteractionFooter } from './story-interaction-footer';
import { getInitialStoryIndex } from './story-preset-utils';
import { StoryStateCard } from './story-state-card';
import { StoryViewer } from './story-viewer';

export interface StoryDeepLinkViewProps {
  initialGroup: StoryGroupDto;
  initialStoryId: string;
}

export function StoryDeepLinkView({ initialGroup, initialStoryId }: StoryDeepLinkViewProps) {
  const router = useRouter();
  const [group, setGroup] = useState<StoryGroupDto | null>(initialGroup);

  const initialStoryIndex = useMemo(
    () => (group ? getInitialStoryIndex(group, initialStoryId) : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleClose = useCallback(() => {
    router.push('/');
  }, [router]);

  const handleStoryViewed = useCallback((storyId: string) => {
    setGroup((prev) => {
      if (!prev) {
        return null;
      }
      const stories = prev.stories.map((item) =>
        item.id === storyId ? { ...item, hasViewed: true } : item,
      );
      return {
        ...prev,
        stories,
        hasUnseen: stories.some((item) => !item.hasViewed),
      };
    });
  }, []);

  const handleStoryDeleted = useCallback(
    (storyId: string) => {
      setGroup((prev) => {
        if (!prev) {
          return null;
        }
        const remaining = prev.stories.filter((item) => item.id !== storyId);
        if (remaining.length === 0) {
          return null;
        }
        return {
          ...prev,
          stories: remaining,
          hasUnseen: remaining.some((item) => !item.hasViewed),
          latestStoryCreatedAt:
            remaining[remaining.length - 1]?.createdAt ?? prev.latestStoryCreatedAt,
        };
      });
    },
    [],
  );

  const handleStoryHearted = useCallback(
    (storyId: string, _authorId: string, hearted: boolean, heartCount: number) => {
      setGroup((prev) => {
        if (!prev) {
          return null;
        }
        return {
          ...prev,
          stories: prev.stories.map((item) =>
            item.id === storyId
              ? { ...item, viewerHasHearted: hearted, heartCount: Math.max(0, heartCount) }
              : item,
          ),
        };
      });
    },
    [],
  );

  if (!group || group.stories.length === 0) {
    return <StoryStateCard variant="unavailable" />;
  }

  return (
    <StoryViewer
      groups={[group]}
      initialGroupIndex={0}
      initialStoryIndex={initialStoryIndex}
      onClose={handleClose}
      onStoryViewed={handleStoryViewed}
      onStoryDeleted={handleStoryDeleted}
      renderFooter={({ story, group: activeGroup, setPaused }) => (
        <StoryInteractionFooter
          key={story.id}
          story={story}
          author={activeGroup.author}
          setPaused={setPaused}
          onStoryHearted={handleStoryHearted}
        />
      )}
    />
  );
}
