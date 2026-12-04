'use client';

import * as React from 'react';
import { LIMITS, type NotificationFilter, type NotificationType } from '@repo/shared';
import {
  Bell,
  Check,
  CheckCheck,
  Heart,
  Loader2,
  MessageSquare,
  Repeat2,
  Rss,
  UserCheck,
  UserPlus,
  Volume2,
  VolumeX,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'nextjs-toploader/app';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getUserInitials } from '@/lib/initials';
import {
  isNotificationSoundMuted,
  setNotificationSoundMuted,
  subscribeNotificationSoundMuted,
} from '@/lib/notification-sound';
import {
  dispatchUnreadNotificationsUpdated,
  formatNotificationActionText,
  type MarkAllNotificationsReadResponse,
  type MarkNotificationReadResponse,
  type NotificationItemDto,
  type PaginatedNotificationsResponse,
  realtimePayloadToNotificationDto,
} from '@/lib/notification-types';
import { formatPostTimestamp } from '@/lib/post-types';
import {
  consumeRecentRealtimeArrival,
  recordAuthoritativeUnreadCount,
  recordOptimisticUnreadCount,
} from '@/lib/unread-badge-store';
import { cn } from '@/lib/utils';

export interface NotificationsViewProps {
  initialItems: NotificationItemDto[];
  initialNextCursor: string | null;
  initialUnreadCount: number;
  initialFilter?: NotificationFilter;
}

function NotificationTypeBadge({ type }: { type: NotificationType }) {
  switch (type) {
    case 'POST_LIKE':
    case 'COMMENT_LIKE':
    case 'STORY_HEART':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-rose-500 text-white ring-2 ring-card"
        >
          <Heart className="size-3 fill-current" />
        </span>
      );
    case 'POST_COMMENT':
    case 'COMMENT_REPLY':
    case 'STORY_REPLY':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-card"
        >
          <MessageSquare className="size-3" />
        </span>
      );
    case 'POST_SHARE':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-emerald-600 text-white ring-2 ring-card"
        >
          <Repeat2 className="size-3" />
        </span>
      );
    case 'FRIEND_REQUEST':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-card"
        >
          <UserPlus className="size-3" />
        </span>
      );
    case 'FRIEND_ACCEPT':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-emerald-600 text-white ring-2 ring-card"
        >
          <UserCheck className="size-3" />
        </span>
      );
    case 'NEW_FOLLOWER':
      return (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full bg-sky-600 text-white ring-2 ring-card"
        >
          <Rss className="size-3" />
        </span>
      );
  }
}

function dedupeNotifications(items: NotificationItemDto[]): NotificationItemDto[] {
  const seen = new Set<string>();
  const result: NotificationItemDto[] = [];
  for (const item of items) {
    if (seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

const NOTIFICATION_CLICK_MARK_READ_WAIT_MS = 400;

export function NotificationsView({
  initialItems,
  initialNextCursor,
  initialUnreadCount,
  initialFilter = 'all',
}: NotificationsViewProps) {
  const router = useRouter();
  const { status: realtimeStatus, onNotificationNew } = useRealtime();
  const [filter, setFilter] = React.useState<NotificationFilter>(initialFilter);
  const [items, setItems] = React.useState<NotificationItemDto[]>(initialItems);
  const [nextCursor, setNextCursor] = React.useState<string | null>(initialNextCursor);
  const [unreadCount, setUnreadCount] = React.useState<number>(initialUnreadCount);
  const [isLoadingTab, setIsLoadingTab] = React.useState(false);
  const [isLoadingMore, setIsLoadingMore] = React.useState(false);
  const [isMarkingAll, setIsMarkingAll] = React.useState(false);
  const [markingIds, setMarkingIds] = React.useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const soundMuted = React.useSyncExternalStore(
    subscribeNotificationSoundMuted,
    isNotificationSoundMuted,
    () => false,
  );

  const filterRef = React.useRef<NotificationFilter>(filter);
  const refreshSeqRef = React.useRef(0);
  const sawRealtimeDropRef = React.useRef(false);
  const navigatingIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  // Sync unread count into AppShell badge after commit (never inside setState updaters).
  React.useEffect(() => {
    dispatchUnreadNotificationsUpdated(unreadCount);
  }, [unreadCount]);

  // Live incoming Socket.IO notifications prepend without page refresh.
  React.useEffect(() => {
    return onNotificationNew((event) => {
      const incoming = realtimePayloadToNotificationDto(event.notification);
      setItems((prev) => {
        if (prev.some((existing) => existing.id === incoming.id)) {
          return prev;
        }
        return [incoming, ...prev];
      });

      setUnreadCount((prev) => {
        const next =
          typeof event.unreadCount === 'number' && Number.isFinite(event.unreadCount)
            ? Math.max(0, Math.floor(event.unreadCount))
            : prev + 1;
        recordAuthoritativeUnreadCount('notifications', next);
        return next;
      });
    });
  }, [onNotificationNew]);

  const fetchNotificationsPage = React.useCallback(
    async (targetFilter: NotificationFilter, cursor?: string | null) => {
      const params = new URLSearchParams({
        filter: targetFilter,
        limit: String(LIMITS.DEFAULT_PAGE_SIZE),
      });
      if (cursor) {
        params.set('cursor', cursor);
      }

      const response = await fetch(`/api/notifications?${params.toString()}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<PaginatedNotificationsResponse> & { error?: { message?: string } })
        | null;

      if (!response.ok || !Array.isArray(payload?.items)) {
        throw new Error(payload?.error?.message ?? 'Could not load notifications.');
      }

      return {
        items: payload.items,
        nextCursor: typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
        unreadCount:
          typeof payload.unreadCount === 'number' && Number.isFinite(payload.unreadCount)
            ? Math.max(0, Math.floor(payload.unreadCount))
            : null,
      };
    },
    [],
  );

  const refreshNotificationsSilently = React.useCallback(async () => {
    const targetFilter = filterRef.current;
    const seq = ++refreshSeqRef.current;
    try {
      const data = await fetchNotificationsPage(targetFilter, null);
      if (seq !== refreshSeqRef.current || filterRef.current !== targetFilter) {
        return;
      }
      setItems(dedupeNotifications(data.items));
      setNextCursor(data.nextCursor);
      if (data.unreadCount !== null) {
        setUnreadCount(data.unreadCount);
        recordAuthoritativeUnreadCount('notifications', data.unreadCount);
        dispatchUnreadNotificationsUpdated(data.unreadCount);
      }
    } catch {
      // ignore transient errors on background sync
    }
  }, [fetchNotificationsPage]);

  // Reconcile immediately if a live notification arrived right before navigation,
  // or when returning to the tab / restoring from browser bfcache.
  React.useEffect(() => {
    if (consumeRecentRealtimeArrival('notifications')) {
      void refreshNotificationsSilently();
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshNotificationsSilently();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void refreshNotificationsSilently();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [refreshNotificationsSilently]);

  // Reconcile after a Socket.IO drop/reconnect so missed events appear immediately.
  React.useEffect(() => {
    if (realtimeStatus === 'reconnecting' || realtimeStatus === 'disconnected') {
      sawRealtimeDropRef.current = true;
      return;
    }
    if (realtimeStatus === 'connected' && sawRealtimeDropRef.current) {
      sawRealtimeDropRef.current = false;
      void refreshNotificationsSilently();
    }
  }, [realtimeStatus, refreshNotificationsSilently]);

  async function handleSwitchFilter(nextFilter: NotificationFilter) {
    if (nextFilter === filter && !errorMessage) {
      return;
    }
    setFilter(nextFilter);
    setErrorMessage(null);
    setIsLoadingTab(true);

    try {
      const data = await fetchNotificationsPage(nextFilter, null);
      if (filterRef.current !== nextFilter) {
        return;
      }
      setItems(dedupeNotifications(data.items));
      setNextCursor(data.nextCursor);
      if (data.unreadCount !== null) {
        setUnreadCount(data.unreadCount);
        dispatchUnreadNotificationsUpdated(data.unreadCount);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not load notifications.');
    } finally {
      setIsLoadingTab(false);
    }
  }

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore) {
      return;
    }
    setErrorMessage(null);
    setIsLoadingMore(true);

    const activeFilter = filter;
    try {
      const data = await fetchNotificationsPage(activeFilter, nextCursor);
      if (filterRef.current !== activeFilter) {
        return;
      }
      setItems((prev) => dedupeNotifications([...prev, ...data.items]));
      setNextCursor(data.nextCursor);
      if (data.unreadCount !== null) {
        setUnreadCount(data.unreadCount);
        dispatchUnreadNotificationsUpdated(data.unreadCount);
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not load more notifications.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  async function handleMarkOneRead(
    notification: NotificationItemDto,
    options: { keepalive?: boolean } = {},
  ) {
    if (notification.isRead || markingIds[notification.id]) {
      return;
    }

    const optimisticReadAt = new Date().toISOString();
    const prevItems = items;
    const prevUnread = unreadCount;
    const optimisticUnread = Math.max(0, prevUnread - 1);

    setErrorMessage(null);
    setMarkingIds((prev) => ({ ...prev, [notification.id]: true }));
    setUnreadCount(optimisticUnread);
    recordOptimisticUnreadCount('notifications', optimisticUnread);
    dispatchUnreadNotificationsUpdated(optimisticUnread);

    setItems((prev) => {
      if (filterRef.current === 'unread') {
        return prev.filter((entry) => entry.id !== notification.id);
      }
      return prev.map((entry) =>
        entry.id === notification.id
          ? { ...entry, isRead: true, readAt: optimisticReadAt }
          : entry,
      );
    });

    try {
      const response = await fetch(`/api/notifications/${encodeURIComponent(notification.id)}/read`, {
        method: 'PATCH',
        credentials: 'same-origin',
        keepalive: Boolean(options.keepalive),
        headers: { Accept: 'application/json' },
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<MarkNotificationReadResponse> & { error?: { message?: string } })
        | null;

      if (!response.ok || payload?.isRead !== true) {
        if (!options.keepalive) {
          setItems(prevItems);
          setUnreadCount(prevUnread);
          dispatchUnreadNotificationsUpdated(prevUnread);
          setErrorMessage(payload?.error?.message ?? 'Could not mark notification as read.');
        }
        return;
      }

      if (typeof payload.unreadCount === 'number' && Number.isFinite(payload.unreadCount)) {
        const next = Math.max(0, Math.floor(payload.unreadCount));
        setUnreadCount(next);
        recordAuthoritativeUnreadCount('notifications', next);
        dispatchUnreadNotificationsUpdated(next);
      }

      if (typeof payload.readAt === 'string' && filterRef.current !== 'unread') {
        const serverReadAt = payload.readAt;
        setItems((prev) =>
          prev.map((entry) =>
            entry.id === notification.id
              ? { ...entry, isRead: true, readAt: serverReadAt }
              : entry,
          ),
        );
      }
    } catch {
      if (!options.keepalive) {
        setItems(prevItems);
        setUnreadCount(prevUnread);
        dispatchUnreadNotificationsUpdated(prevUnread);
        setErrorMessage('Network error while updating notification.');
      }
    } finally {
      setMarkingIds((prev) => {
        const next = { ...prev };
        delete next[notification.id];
        return next;
      });
    }
  }

  async function handleMarkAllRead() {
    if (unreadCount === 0 || isMarkingAll) {
      return;
    }

    const prevItems = items;
    const prevUnread = unreadCount;
    const optimisticReadAt = new Date().toISOString();

    setErrorMessage(null);
    setIsMarkingAll(true);
    setUnreadCount(0);
    recordOptimisticUnreadCount('notifications', 0);
    dispatchUnreadNotificationsUpdated(0);

    setItems((prev) => {
      if (filterRef.current === 'unread') {
        return [];
      }
      return prev.map((entry) =>
        entry.isRead ? entry : { ...entry, isRead: true, readAt: optimisticReadAt },
      );
    });

    try {
      const response = await fetch('/api/notifications/read-all', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<MarkAllNotificationsReadResponse> & { error?: { message?: string } })
        | null;

      if (!response.ok || typeof payload?.unreadCount !== 'number') {
        setItems(prevItems);
        setUnreadCount(prevUnread);
        dispatchUnreadNotificationsUpdated(prevUnread);
        setErrorMessage(payload?.error?.message ?? 'Could not mark all notifications as read.');
        return;
      }

      const nextUnread = Math.max(0, Math.floor(payload.unreadCount));
      setUnreadCount(nextUnread);
      recordAuthoritativeUnreadCount('notifications', nextUnread);
      dispatchUnreadNotificationsUpdated(nextUnread);
      if (filterRef.current === 'unread' && nextUnread === 0) {
        setNextCursor(null);
      }
    } catch {
      setItems(prevItems);
      setUnreadCount(prevUnread);
      dispatchUnreadNotificationsUpdated(prevUnread);
      setErrorMessage('Network error while marking notifications as read.');
    } finally {
      setIsMarkingAll(false);
    }
  }

  async function handleNotificationLinkClick(
    event: React.MouseEvent<HTMLAnchorElement>,
    item: NotificationItemDto,
  ) {
    if (item.isRead) {
      return;
    }

    const isPrimaryUnmodifiedClick =
      event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

    if (!isPrimaryUnmodifiedClick) {
      void handleMarkOneRead(item, { keepalive: true });
      return;
    }

    event.preventDefault();
    if (navigatingIdRef.current === item.id) {
      return;
    }
    navigatingIdRef.current = item.id;

    try {
      const markPromise = handleMarkOneRead(item, { keepalive: true });
      await Promise.race([
        markPromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, NOTIFICATION_CLICK_MARK_READ_WAIT_MS);
        }),
      ]);
      router.push(item.href);
    } finally {
      if (navigatingIdRef.current === item.id) {
        navigatingIdRef.current = null;
      }
    }
  }

  return (
    <section aria-label="Notifications" className="flex flex-1 flex-col md:block md:space-y-4">
      <Card className="flex flex-1 flex-col overflow-hidden rounded-none border-0 bg-card shadow-none md:block md:rounded-xl md:border md:border-border md:shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-1.5 pt-3.5 md:border-b md:border-border md:px-5 md:py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-foreground">Notifications</h1>
            {unreadCount > 0 ? (
              <span
                data-testid="notifications-unread-summary"
                className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-primary/15 px-2 text-xs font-semibold text-primary"
              >
                {unreadCount} unread
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setNotificationSoundMuted(!soundMuted)}
              aria-label={soundMuted ? 'Unmute notification sounds' : 'Mute notification sounds'}
              aria-pressed={soundMuted}
              title={soundMuted ? 'Notification sounds muted' : 'Notification sounds on'}
              data-testid="notifications-sound-toggle"
              className="size-10 rounded-full text-muted-foreground hover:text-foreground sm:size-9"
            >
              {soundMuted ? (
                <VolumeX className="size-4" aria-hidden="true" />
              ) : (
                <Volume2 className="size-4" aria-hidden="true" />
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={unreadCount === 0 || isMarkingAll}
              onClick={() => void handleMarkAllRead()}
              data-testid="mark-all-read-button"
              className="min-h-10 gap-1.5 text-primary hover:bg-primary/10 hover:text-primary sm:min-h-9"
            >
              {isMarkingAll ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCheck className="size-4" aria-hidden="true" />
              )}
              <span>Mark all as read</span>
            </Button>
          </div>
        </div>

        {/* All / Unread filter tabs */}
        <div
          role="tablist"
          aria-label="Filter notifications"
          className="flex items-center gap-1.5 border-b border-border/60 px-4 pb-2.5 pt-1 md:border-border md:px-5 md:py-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === 'all'}
            data-testid="notifications-tab-all"
            onClick={() => void handleSwitchFilter('all')}
            className={cn(
              'inline-flex min-h-10 items-center rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9',
              filter === 'all'
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            All
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filter === 'unread'}
            data-testid="notifications-tab-unread"
            onClick={() => void handleSwitchFilter('unread')}
            className={cn(
              'inline-flex min-h-10 items-center gap-1.5 rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9',
              filter === 'unread'
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <span>Unread</span>
            {unreadCount > 0 ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-destructive-foreground">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            ) : null}
          </button>
        </div>

        {errorMessage ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/10 px-4 py-2.5 text-sm text-destructive sm:px-5"
          >
            <span>{errorMessage}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleSwitchFilter(filter)}
            >
              Retry
            </Button>
          </div>
        ) : null}

        {/* Notification List */}
        {isLoadingTab ? (
          <div className="p-4 md:divide-y md:divide-border md:p-5" aria-busy="true">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <Skeleton className="size-11 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div
            data-testid="notifications-empty-state"
            className="flex flex-col items-center justify-center px-6 py-14 text-center"
          >
            <div className="mb-3 flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Bell className="size-6" aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-foreground">
              {filter === 'unread' ? 'All caught up!' : 'No notifications yet'}
            </h2>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">
              {filter === 'unread'
                ? 'You have no unread notifications right now.'
                : 'When people like, comment on, or share your posts, or connect with you, you will see it here in real time.'}
            </p>
          </div>
        ) : (
          <ul
            data-testid="notifications-list"
            className="md:divide-y md:divide-border"
          >
            {items.map((item) => {
              const actionText = formatNotificationActionText(item.type);
              const excerpt = item.commentExcerpt ?? item.postExcerpt ?? item.storyExcerpt;
              const isMarking = Boolean(markingIds[item.id]);

              return (
                <li
                  key={item.id}
                  data-testid={`notification-item-${item.id}`}
                  data-unread={item.isRead ? 'false' : 'true'}
                  className={cn(
                    'flex items-start gap-3 px-4 py-3.5 transition-colors sm:px-5',
                    item.isRead ? 'bg-card hover:bg-muted/40' : 'bg-primary/5 hover:bg-primary/10',
                  )}
                >
                  <Link
                    href={item.href}
                    prefetch={false}
                    onClick={(event) => {
                      void handleNotificationLinkClick(event, item);
                    }}
                    className="flex min-w-0 flex-1 items-start gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="relative mt-0.5 shrink-0">
                      <Avatar className="size-11" storyRing={item.actor.storyRing ?? 'none'}>
                        {item.actor.image ? (
                          <AvatarImage src={item.actor.image} alt={item.actor.name} />
                        ) : null}
                        <AvatarFallback>
                          {getUserInitials(item.actor.name, item.actor.username)}
                        </AvatarFallback>
                      </Avatar>
                      <NotificationTypeBadge type={item.type} />
                    </span>

                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="break-words text-sm leading-snug text-foreground">
                        <span className="font-semibold">{item.actor.name}</span>{' '}
                        <span className={cn(!item.isRead && 'font-medium')}>{actionText}</span>
                      </p>

                      {excerpt ? (
                        <p className="line-clamp-2 break-words text-xs text-muted-foreground">
                          &ldquo;{excerpt}&rdquo;
                        </p>
                      ) : null}

                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <time dateTime={item.createdAt}>{formatPostTimestamp(item.createdAt)}</time>
                        {!item.isRead ? (
                          <span className="font-medium text-primary">· Unread</span>
                        ) : null}
                      </div>
                    </div>
                  </Link>

                  <div className="flex shrink-0 items-center gap-2 self-center">
                    {!item.isRead ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isMarking}
                          aria-label={`Mark notification from ${item.actor.name} as read`}
                          data-testid={`mark-read-${item.id}`}
                          onClick={() => void handleMarkOneRead(item)}
                          className="min-h-11 px-2.5 text-xs text-muted-foreground hover:text-foreground sm:min-h-8"
                        >
                          {isMarking ? (
                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Check className="size-3.5" aria-hidden="true" />
                          )}
                          <span className="hidden sm:inline">Mark read</span>
                        </Button>
                        <span
                          aria-hidden="true"
                          className="size-2.5 shrink-0 rounded-full bg-primary"
                        />
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor && !isLoadingTab ? (
          <div className="flex justify-center border-t border-border p-4">
            <Button
              type="button"
              variant="outline"
              disabled={isLoadingMore}
              onClick={() => void handleLoadMore()}
              data-testid="notifications-load-more"
              className="min-h-11 min-w-36 sm:min-h-9"
            >
              {isLoadingMore ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                  Loading...
                </>
              ) : (
                'Load more'
              )}
            </Button>
          </div>
        ) : null}
      </Card>
    </section>
  );
}
