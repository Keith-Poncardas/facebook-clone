import { LIMITS, type StoryBackground } from '@repo/shared';
import {
  STORY_BACKGROUND_PRESETS,
  type StoryAuthorDto,
  type StoryBackgroundPreset,
  type StoryFeedResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
} from '@/lib/story-types';

/** Auto-advance playback duration per story slide (5 seconds). */
export const STORY_DURATION_MS = 5000;

export function createEmptyStoryFeed(): StoryFeedResponseDto {
  return {
    ownGroup: null,
    groups: [],
    ownActiveCount: 0,
    maxActiveStories: LIMITS.STORY_MAX_ACTIVE,
  };
}

export function getStoryBackgroundPreset(
  style: StoryBackground | null | undefined,
): StoryBackgroundPreset {
  const match = STORY_BACKGROUND_PRESETS.find((preset) => preset.id === style);
  return match ?? STORY_BACKGROUND_PRESETS[0]!;
}

/**
 * Picks the representative thumbnail story for a tray card:
 * prefers the first unseen story, falling back to the newest story in the group.
 */
export function getStoryPreviewItem(group: StoryGroupDto): StoryItemDto | null {
  if (group.stories.length === 0) {
    return null;
  }
  const firstUnseen = group.stories.find((story) => !story.hasViewed);
  return firstUnseen ?? group.stories[group.stories.length - 1] ?? null;
}

/**
 * Resolves the initial slide index when opening a user's story group:
 * explicit story ID (deep-link) -> first unseen story -> index 0.
 */
export function getInitialStoryIndex(group: StoryGroupDto, explicitStoryId?: string): number {
  if (group.stories.length === 0) {
    return 0;
  }
  if (explicitStoryId) {
    const exactIndex = group.stories.findIndex((story) => story.id === explicitStoryId);
    if (exactIndex >= 0) {
      return exactIndex;
    }
  }
  const firstUnseenIndex = group.stories.findIndex((story) => !story.hasViewed);
  return firstUnseenIndex >= 0 ? firstUnseenIndex : 0;
}

/**
 * Maintains backend tray ordering: unseen groups newest-first, then seen groups newest-first.
 */
export function sortOtherStoryGroups(groups: readonly StoryGroupDto[]): StoryGroupDto[] {
  return [...groups].sort((a, b) => {
    if (a.hasUnseen !== b.hasUnseen) {
      return a.hasUnseen ? -1 : 1;
    }
    const timeDiff =
      new Date(b.latestStoryCreatedAt).getTime() - new Date(a.latestStoryCreatedAt).getTime();
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return a.author.id.localeCompare(b.author.id);
  });
}

function updateGroupWithViewedStory(group: StoryGroupDto, storyId: string): StoryGroupDto {
  let changed = false;
  const stories = group.stories.map((story) => {
    if (story.id !== storyId || story.hasViewed) {
      return story;
    }
    changed = true;
    return { ...story, hasViewed: true };
  });

  if (!changed) {
    return group;
  }

  return {
    ...group,
    stories,
    hasUnseen: stories.some((story) => !story.hasViewed),
  };
}

export function applyStoryCreatedToFeed(
  feed: StoryFeedResponseDto,
  author: StoryAuthorDto,
  story: StoryItemDto,
  activeCount: number,
): StoryFeedResponseDto {
  const existingStories = (feed.ownGroup?.stories ?? []).filter((item) => item.id !== story.id);
  const nextStories = [...existingStories, story].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const latestStory = nextStories[nextStories.length - 1] ?? story;

  const ownGroup: StoryGroupDto = {
    author: feed.ownGroup?.author ?? author,
    isOwn: true,
    hasUnseen: nextStories.some((item) => !item.hasViewed),
    latestStoryCreatedAt: latestStory.createdAt,
    stories: nextStories,
  };

  return {
    ...feed,
    ownGroup,
    ownActiveCount: Math.max(activeCount, nextStories.length),
  };
}

export function applyStoryViewedToFeed(
  feed: StoryFeedResponseDto,
  storyId: string,
  authorId: string,
): StoryFeedResponseDto {
  if (feed.ownGroup && feed.ownGroup.author.id === authorId) {
    return {
      ...feed,
      ownGroup: updateGroupWithViewedStory(feed.ownGroup, storyId),
    };
  }

  let anyChanged = false;
  const updatedGroups = feed.groups.map((group) => {
    if (group.author.id !== authorId) {
      return group;
    }
    const nextGroup = updateGroupWithViewedStory(group, storyId);
    if (nextGroup !== group) {
      anyChanged = true;
    }
    return nextGroup;
  });

  if (!anyChanged) {
    return feed;
  }

  return {
    ...feed,
    groups: sortOtherStoryGroups(updatedGroups),
  };
}

export function applyStoryDeletedToFeed(
  feed: StoryFeedResponseDto,
  storyId: string,
  authorId: string,
  activeCount: number,
): StoryFeedResponseDto {
  if (feed.ownGroup && feed.ownGroup.author.id === authorId) {
    const remaining = feed.ownGroup.stories.filter((item) => item.id !== storyId);
    const ownGroup: StoryGroupDto | null =
      remaining.length > 0
        ? {
            ...feed.ownGroup,
            stories: remaining,
            hasUnseen: remaining.some((item) => !item.hasViewed),
            latestStoryCreatedAt:
              remaining[remaining.length - 1]?.createdAt ?? feed.ownGroup.latestStoryCreatedAt,
          }
        : null;

    return {
      ...feed,
      ownGroup,
      ownActiveCount: Math.max(0, activeCount),
    };
  }

  const remainingGroups: StoryGroupDto[] = [];
  for (const group of feed.groups) {
    if (group.author.id !== authorId) {
      remainingGroups.push(group);
      continue;
    }
    const remaining = group.stories.filter((item) => item.id !== storyId);
    if (remaining.length > 0) {
      remainingGroups.push({
        ...group,
        stories: remaining,
        hasUnseen: remaining.some((item) => !item.hasViewed),
        latestStoryCreatedAt:
          remaining[remaining.length - 1]?.createdAt ?? group.latestStoryCreatedAt,
      });
    }
  }

  return {
    ...feed,
    groups: sortOtherStoryGroups(remainingGroups),
  };
}

export function applyStoryHeartedToFeed(
  feed: StoryFeedResponseDto,
  storyId: string,
  authorId: string,
  hearted: boolean,
  heartCount: number,
): StoryFeedResponseDto {
  const safeCount = Math.max(0, Math.floor(heartCount));

  if (feed.ownGroup && feed.ownGroup.author.id === authorId) {
    return {
      ...feed,
      ownGroup: {
        ...feed.ownGroup,
        stories: feed.ownGroup.stories.map((item) =>
          item.id === storyId
            ? { ...item, viewerHasHearted: hearted, heartCount: safeCount }
            : item,
        ),
      },
    };
  }

  let anyChanged = false;
  const updatedGroups = feed.groups.map((group) => {
    if (group.author.id !== authorId) {
      return group;
    }
    const nextStories = group.stories.map((item) => {
      if (item.id !== storyId) {
        return item;
      }
      anyChanged = true;
      return { ...item, viewerHasHearted: hearted, heartCount: safeCount };
    });
    return { ...group, stories: nextStories };
  });

  if (!anyChanged) {
    return feed;
  }

  return {
    ...feed,
    groups: updatedGroups,
  };
}
