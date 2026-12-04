import type { PostVisibility, StoryRingStatus } from '@repo/shared';

export interface PostAuthorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface PostMediaDto {
  id: string;
  secureUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  displayOrder: number;
}

export interface SharedPostPreviewDto {
  id: string;
  author: PostAuthorDto;
  content: string | null;
  visibility: 'PUBLIC';
  media: PostMediaDto[];
  editedAt: string | null;
  createdAt: string;
}

export type SharedPostState =
  | { status: 'AVAILABLE'; post: SharedPostPreviewDto }
  | { status: 'UNAVAILABLE' };

export interface PostDto {
  id: string;
  author: PostAuthorDto;
  content: string | null;
  visibility: PostVisibility;
  isShare: boolean;
  sharedPostId: string | null;
  sharedPost: SharedPostState | null;
  media: PostMediaDto[];
  counts: {
    likes: number;
    comments: number;
    shares: number;
  };
  viewerHasLiked: boolean;
  isAuthor: boolean;
  editedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PostLikeMutationResult {
  postId: string;
  liked: boolean;
  likesCount: number;
}

export interface SharePostMutationResult {
  post: PostDto;
  sharedOriginalPostId: string;
  originalSharesCount: number;
}

export interface PaginatedPostsResponse {
  items: PostDto[];
  nextCursor: string | null;
}

export interface PostVisibilityOption {
  value: PostVisibility;
  label: string;
  shortLabel: string;
  description: string;
}

export const POST_VISIBILITY_OPTIONS: readonly PostVisibilityOption[] = [
  {
    value: 'PUBLIC',
    label: 'Public',
    shortLabel: 'Public',
    description: 'Anyone on or off SocialBook',
  },
  {
    value: 'FRIENDS',
    label: 'Friends',
    shortLabel: 'Friends',
    description: 'Your accepted friends only',
  },
  {
    value: 'ONLY_ME',
    label: 'Only me',
    shortLabel: 'Only me',
    description: 'Visible only to you',
  },
] as const;

export const POST_VISIBILITY_MAP: Record<PostVisibility, PostVisibilityOption> = {
  PUBLIC: POST_VISIBILITY_OPTIONS[0]!,
  FRIENDS: POST_VISIBILITY_OPTIONS[1]!,
  ONLY_ME: POST_VISIBILITY_OPTIONS[2]!,
};

/**
 * Formats an ISO post timestamp into a compact, readable date/time label.
 * Deterministic UTC fallback avoids SSR/CSR locale hydration mismatches.
 */
export function formatPostTimestamp(isoString: string, nowMs: number = Date.now()): string {
  const date = new Date(isoString);
  const ts = date.getTime();
  if (Number.isNaN(ts)) {
    return '';
  }

  const diffSeconds = Math.floor((nowMs - ts) / 1000);
  if (diffSeconds >= 0 && diffSeconds < 60) {
    return 'Just now';
  }
  if (diffSeconds >= 60 && diffSeconds < 3600) {
    const mins = Math.floor(diffSeconds / 60);
    return `${mins}m`;
  }
  if (diffSeconds >= 3600 && diffSeconds < 86400) {
    const hours = Math.floor(diffSeconds / 3600);
    return `${hours}h`;
  }
  if (diffSeconds >= 86400 && diffSeconds < 7 * 86400) {
    const days = Math.floor(diffSeconds / 86400);
    return `${days}d`;
  }

  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function buildPostMetaDescription(
  post: Pick<PostDto, 'author' | 'content' | 'media'> &
    Partial<Pick<PostDto, 'isShare' | 'sharedPost'>>,
): string {
  const trimmed = post.content?.replace(/\s+/g, ' ').trim();
  if (trimmed && trimmed.length > 0) {
    return trimmed.length > 155 ? `${trimmed.slice(0, 152)}...` : trimmed;
  }
  const photoCount = post.media.length;
  if (photoCount > 0) {
    return `${post.author.name} shared ${photoCount} ${photoCount === 1 ? 'photo' : 'photos'} on SocialBook.`;
  }
  if (post.isShare && post.sharedPost?.status === 'AVAILABLE') {
    return `${post.author.name} shared a post by ${post.sharedPost.post.author.name} on SocialBook.`;
  }
  return `View ${post.author.name}'s post on SocialBook.`;
}

/**
 * Resolves the underlying `PUBLIC` post preview that can be reshared from a `PostCard`,
 * keeping in-app shares 1-level deep. Returns `null` if the post is non-public or unavailable.
 */
export function resolveShareableTarget(post: PostDto): SharedPostPreviewDto | null {
  if (post.isShare) {
    return post.sharedPost?.status === 'AVAILABLE' ? post.sharedPost.post : null;
  }
  if (post.visibility !== 'PUBLIC') {
    return null;
  }
  return {
    id: post.id,
    author: post.author,
    content: post.content,
    visibility: 'PUBLIC',
    media: post.media,
    editedAt: post.editedAt,
    createdAt: post.createdAt,
  };
}
