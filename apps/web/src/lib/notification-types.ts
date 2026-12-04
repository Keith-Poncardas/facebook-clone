import {
  type NotificationFilter,
  type NotificationType,
  type RealtimeNotificationPayload,
  type StoryRingStatus,
} from '@repo/shared';

export const UNREAD_NOTIFICATIONS_EVENT = 'socialbook:unread-notifications-updated' as const;

export interface UnreadNotificationsUpdatedDetail {
  count: number;
}

export interface NotificationActorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface NotificationItemDto {
  id: string;
  type: NotificationType;
  actor: NotificationActorDto;
  postId: string | null;
  commentId: string | null;
  storyId: string | null;
  conversationId: string | null;
  postExcerpt: string | null;
  commentExcerpt: string | null;
  storyExcerpt: string | null;
  href: string;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface PaginatedNotificationsResponse {
  items: NotificationItemDto[];
  nextCursor: string | null;
  unreadCount: number;
}

export interface MarkNotificationReadResponse {
  id: string;
  isRead: true;
  readAt: string;
  unreadCount: number;
}

export interface MarkAllNotificationsReadResponse {
  updatedCount: number;
  unreadCount: number;
}

export const NOTIFICATION_EXCERPT_MAX_LENGTH = 120;

export function parseNotificationFilter(raw?: string | null): NotificationFilter {
  return raw?.trim().toLowerCase() === 'unread' ? 'unread' : 'all';
}

export function buildNotificationExcerpt(
  text: string | null | undefined,
  maxLength = NOTIFICATION_EXCERPT_MAX_LENGTH,
): string | null {
  if (typeof text !== 'string') {
    return null;
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) {
    return null;
  }
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function buildNotificationHref(input: {
  type: NotificationType;
  actorUsername: string;
  postId: string | null;
  commentId: string | null;
  storyId?: string | null;
  conversationId?: string | null;
}): string {
  const encodedUsername = encodeURIComponent(input.actorUsername);

  switch (input.type) {
    case 'POST_LIKE':
    case 'POST_SHARE':
      return input.postId
        ? `/posts/${encodeURIComponent(input.postId)}`
        : `/u/${encodedUsername}`;

    case 'POST_COMMENT':
    case 'COMMENT_REPLY':
    case 'COMMENT_LIKE':
      if (!input.postId) {
        return `/u/${encodedUsername}`;
      }
      return input.commentId
        ? `/posts/${encodeURIComponent(input.postId)}?comment=${encodeURIComponent(input.commentId)}#comment-${encodeURIComponent(input.commentId)}`
        : `/posts/${encodeURIComponent(input.postId)}`;

    case 'FRIEND_REQUEST':
      return '/friends?tab=incoming';

    case 'FRIEND_ACCEPT':
    case 'NEW_FOLLOWER':
      return `/u/${encodedUsername}`;

    case 'STORY_HEART':
      return input.storyId
        ? `/stories/${encodeURIComponent(input.storyId)}`
        : `/u/${encodedUsername}`;

    case 'STORY_REPLY':
      return input.conversationId
        ? `/messages?c=${encodeURIComponent(input.conversationId)}`
        : '/messages';
  }
}

export function formatNotificationActionText(type: NotificationType): string {
  switch (type) {
    case 'POST_LIKE':
      return 'liked your post';
    case 'POST_COMMENT':
      return 'commented on your post';
    case 'COMMENT_REPLY':
      return 'replied to your comment';
    case 'COMMENT_LIKE':
      return 'liked your comment';
    case 'POST_SHARE':
      return 'shared your post';
    case 'FRIEND_REQUEST':
      return 'sent you a friend request';
    case 'FRIEND_ACCEPT':
      return 'accepted your friend request';
    case 'NEW_FOLLOWER':
      return 'started following you';
    case 'STORY_HEART':
      return 'loved your story';
    case 'STORY_REPLY':
      return 'replied to your story';
  }
}

export function realtimePayloadToNotificationDto(
  payload: RealtimeNotificationPayload,
): NotificationItemDto {
  const actorUsername = payload.actorUsername ?? 'user';
  const actorName = payload.actorName ?? actorUsername;

  return {
    id: payload.id,
    type: payload.type,
    actor: {
      id: payload.actorId,
      name: actorName,
      username: actorUsername,
      image: payload.actorImage ?? null,
    },
    postId: payload.postId,
    commentId: payload.commentId,
    storyId: payload.storyId ?? null,
    conversationId: payload.conversationId ?? null,
    postExcerpt: payload.postExcerpt ?? null,
    commentExcerpt: payload.commentExcerpt ?? null,
    storyExcerpt: payload.storyExcerpt ?? null,
    href: buildNotificationHref({
      type: payload.type,
      actorUsername,
      postId: payload.postId,
      commentId: payload.commentId,
      storyId: payload.storyId ?? null,
      conversationId: payload.conversationId ?? null,
    }),
    isRead: payload.isRead,
    readAt: null,
    createdAt: payload.createdAt,
  };
}

export function dispatchUnreadNotificationsUpdated(count: number): void {
  if (typeof window === 'undefined') {
    return;
  }
  const normalized = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  window.dispatchEvent(
    new CustomEvent<UnreadNotificationsUpdatedDetail>(UNREAD_NOTIFICATIONS_EVENT, {
      detail: { count: normalized },
    }),
  );
}
