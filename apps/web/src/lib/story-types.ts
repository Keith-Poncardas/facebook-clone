import {
  type StoryBackground,
  type StoryType,
  type StoryVisibility,
} from '@repo/shared';
import { type MessageDto } from './messaging-types';

export type StoryRingStatus = 'none' | 'unseen' | 'seen';

export interface StoryAuthorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface StoryItemDto {
  id: string;
  authorId: string;
  type: StoryType;
  visibility: StoryVisibility;
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  textContent: string | null;
  backgroundStyle: StoryBackground | null;
  createdAt: string;
  expiresAt: string;
  hasViewed: boolean;
  heartCount: number;
  viewerHasHearted: boolean;
  /** Non-author viewer count, populated strictly for the story author; `null` for other viewers. */
  viewCount: number | null;
}

export interface StoryGroupDto {
  author: StoryAuthorDto;
  isOwn: boolean;
  hasUnseen: boolean;
  latestStoryCreatedAt: string;
  stories: StoryItemDto[];
}

export interface CreateStoryResponseDto {
  story: StoryItemDto;
  activeCount: number;
}

export interface StoryFeedResponseDto {
  ownGroup: StoryGroupDto | null;
  groups: StoryGroupDto[];
  ownActiveCount: number;
  maxActiveStories: number;
}

export interface UserStoriesResponseDto {
  group: StoryGroupDto | null;
}

export interface StoryDetailResponseDto {
  story: StoryItemDto;
  group: StoryGroupDto;
}

export interface DeleteStoryResponseDto {
  deleted: true;
  id: string;
  activeCount: number;
}

export interface RecordStoryViewResponseDto {
  storyId: string;
  viewed: true;
  viewedAt: string;
}

export interface StoryViewerDto {
  user: StoryAuthorDto;
  viewedAt: string;
}

export interface StoryViewsListResponseDto {
  storyId: string;
  totalViews: number;
  viewers: StoryViewerDto[];
}

export interface ToggleStoryHeartResponseDto {
  storyId: string;
  hearted: boolean;
  heartCount: number;
}

export interface ReplyToStoryResponseDto {
  conversationId: string;
  createdConversation: boolean;
  deduplicated: boolean;
  message: MessageDto;
}

export interface StoryBackgroundPreset {
  id: StoryBackground;
  label: string;
  gradientClass: string;
}

export const STORY_BACKGROUND_PRESETS: readonly StoryBackgroundPreset[] = [
  {
    id: 'OCEAN_BLUE',
    label: 'Ocean Blue',
    gradientClass: 'bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-700 text-white',
  },
  {
    id: 'SUNSET_CORAL',
    label: 'Sunset Coral',
    gradientClass: 'bg-gradient-to-br from-amber-500 via-rose-500 to-fuchsia-700 text-white',
  },
  {
    id: 'MIDNIGHT_SLATE',
    label: 'Midnight Slate',
    gradientClass: 'bg-gradient-to-br from-slate-800 via-zinc-900 to-neutral-950 text-white',
  },
] as const;
