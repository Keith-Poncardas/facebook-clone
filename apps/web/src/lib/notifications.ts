import {
  and,
  comments,
  count,
  type Database,
  desc,
  eq,
  inArray,
  notifications,
  or,
  posts,
  PUBLIC_USER_COLUMNS,
  sql,
  stories,
  users,
} from '@repo/db';
import {
  AppError,
  decodeTimestampCursor,
  encodeTimestampCursor,
  LIMITS,
  type NotificationFilter,
  type NotificationType,
  REDIS_KEYS,
  REDIS_TTLS,
  type RealtimeNotificationEvent,
  uuidSchema,
} from '@repo/shared';
import {
  createLogger,
  getRedisClient,
  type Logger,
  type RedisPublisherLike,
} from '@repo/shared/server';
import { type BetterAuthRedisClientLike } from './auth-storage';
import {
  buildNotificationExcerpt,
  buildNotificationHref,
  type MarkAllNotificationsReadResponse,
  type MarkNotificationReadResponse,
  type NotificationActorDto,
  type NotificationItemDto,
  type PaginatedNotificationsResponse,
} from './notification-types';
import { publishNotificationEvent } from './realtime-publisher';
import { getAcceptedFriendIds } from './social-relationships';
import { getStoryRingStatusMap } from './story-rings';

export type NotificationRedisClientLike = Partial<
  Pick<BetterAuthRedisClientLike, 'get' | 'set' | 'del'>
> &
  Partial<RedisPublisherLike>;

export interface NotificationServiceDeps {
  db: Database;
  redis?: NotificationRedisClientLike | null;
  keyPrefix?: string;
  logger?: Logger;
  publishNotification?: (payload: RealtimeNotificationEvent) => Promise<boolean>;
}

export interface CreateNotificationInput {
  recipientId: string;
  actorId: string;
  type: NotificationType;
  postId?: string | null;
  commentId?: string | null;
  storyId?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
  storyExcerpt?: string | null;
}

export interface CreateNotificationResult {
  created: boolean;
  notification: NotificationItemDto | null;
  unreadCount?: number;
}

export interface ListNotificationsOptions {
  cursor?: string;
  limit?: number;
  filter?: NotificationFilter;
}

const defaultLogger = createLogger('notifications');

function normalizeId(value: string): string {
  return value.trim().toLowerCase();
}

function buildUnreadCacheKey(userId: string, keyPrefix = ''): string {
  return `${keyPrefix}${REDIS_KEYS.unreadNotifications(normalizeId(userId))}`;
}

/**
 * Returns the deterministic deduplication key for toggleable notification types
 * (`POST_LIKE`, `COMMENT_LIKE`, `NEW_FOLLOWER`, `FRIEND_REQUEST`), or `null` for
 * non-toggleable events (`POST_COMMENT`, `COMMENT_REPLY`, `POST_SHARE`, `FRIEND_ACCEPT`).
 * Paired with PostgreSQL's partial unique index `notifications_dedup_uidx` on
 * `(recipient_id, actor_id, dedup_key) WHERE dedup_key IS NOT NULL`.
 */
export function buildNotificationDedupKey(input: {
  type: NotificationType;
  postId?: string | null;
  commentId?: string | null;
  storyId?: string | null;
  messageId?: string | null;
}): string | null {
  switch (input.type) {
    case 'POST_LIKE':
      return input.postId ? `POST_LIKE:${normalizeId(input.postId)}` : null;
    case 'COMMENT_LIKE':
      return input.commentId ? `COMMENT_LIKE:${normalizeId(input.commentId)}` : null;
    case 'NEW_FOLLOWER':
      return 'NEW_FOLLOWER';
    case 'FRIEND_REQUEST':
      return 'FRIEND_REQUEST';
    case 'STORY_HEART':
      return input.storyId ? `STORY_HEART:${normalizeId(input.storyId)}` : null;
    case 'STORY_REPLY':
      return input.messageId ? `STORY_REPLY:${normalizeId(input.messageId)}` : null;
    case 'POST_COMMENT':
    case 'COMMENT_REPLY':
    case 'POST_SHARE':
    case 'FRIEND_ACCEPT':
      return null;
  }
}

async function queryUnreadNotificationsCountFromDb(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<number> {
  const [agg] = await db
    .select({ value: count() })
    .from(notifications)
    .where(and(eq(notifications.recipientId, userId), eq(notifications.isRead, false)));
  return Number(agg?.value ?? 0);
}

/**
 * Invalidates the cached unread notification badge count in Redis (`cache:unread:notif:<userId>`).
 * Best-effort: logs and ignores transient Redis errors.
 */
export async function invalidateUnreadNotificationsCache(
  redis: NotificationRedisClientLike | null | undefined,
  userId: string,
  options: { keyPrefix?: string; logger?: Logger } = {},
): Promise<void> {
  if (!redis || typeof redis.del !== 'function') {
    return;
  }
  const logger = options.logger ?? defaultLogger;
  const key = buildUnreadCacheKey(userId, options.keyPrefix);
  try {
    await redis.del(key);
  } catch (error) {
    logger.warn('Failed to invalidate unread notifications cache in Redis', { userId, error });
  }
}

async function writeUnreadNotificationsCache(
  redis: NotificationRedisClientLike | null | undefined,
  userId: string,
  unreadCount: number,
  options: { keyPrefix?: string; logger?: Logger } = {},
): Promise<void> {
  if (!redis || typeof redis.set !== 'function') {
    return;
  }
  const logger = options.logger ?? defaultLogger;
  const key = buildUnreadCacheKey(userId, options.keyPrefix);
  try {
    await redis.set(key, String(Math.max(0, Math.floor(unreadCount))), 'EX', REDIS_TTLS.UNREAD_NOTIF_SECONDS);
  } catch (error) {
    logger.warn('Failed to populate unread notifications cache in Redis', { userId, error });
  }
}

/**
 * Read-through Redis cache (`cache:unread:notif:<userId>`, TTL 300s) for a user's
 * unread notification badge count, falling back to PostgreSQL on cache miss or Redis outage.
 */
export async function getUnreadNotificationsCount(
  deps: Pick<NotificationServiceDeps, 'db' | 'redis' | 'keyPrefix' | 'logger'>,
  userId: string,
): Promise<number> {
  const logger = deps.logger ?? defaultLogger;
  const key = buildUnreadCacheKey(userId, deps.keyPrefix);

  if (deps.redis && typeof deps.redis.get === 'function') {
    try {
      const cached = await deps.redis.get(key);
      if (typeof cached === 'string' && /^\d+$/.test(cached.trim())) {
        return Number.parseInt(cached.trim(), 10);
      }
    } catch (error) {
      logger.warn('Failed to read unread notifications cache from Redis; falling back to PostgreSQL', {
        userId,
        error,
      });
    }
  }

  const freshCount = await queryUnreadNotificationsCountFromDb(deps.db, userId);
  await writeUnreadNotificationsCache(deps.redis, userId, freshCount, {
    keyPrefix: deps.keyPrefix,
    logger,
  });
  return freshCount;
}

/**
 * Convenience helper for Server Components to fetch unread notification counts using
 * the shared Redis client when available, gracefully degrading to PostgreSQL otherwise.
 */
export async function getServerUnreadNotificationsCount(
  db: Database,
  userId: string,
): Promise<number> {
  let redis: NotificationRedisClientLike | null = null;
  try {
    redis = getRedisClient();
  } catch {
    redis = null;
  }
  return getUnreadNotificationsCount({ db, redis }, userId);
}

/**
 * Persists a social notification with strict self-suppression (`actorId !== recipientId`)
 * and database-level toggle-spam deduplication (`ON CONFLICT DO NOTHING` on `dedup_key`).
 * On actual insertion, invalidates & refreshes the Redis unread count cache and publishes
 * `rt:events:notification` best-effort for instant live browser delivery.
 */
export async function createNotification(
  deps: NotificationServiceDeps,
  input: CreateNotificationInput,
): Promise<CreateNotificationResult> {
  const logger = deps.logger ?? defaultLogger;
  const normalizedActor = normalizeId(input.actorId);
  const normalizedRecipient = normalizeId(input.recipientId);

  // Strict self-suppression (defense-in-depth alongside DB CHECK recipient_id <> actor_id).
  if (normalizedActor === normalizedRecipient) {
    return { created: false, notification: null };
  }

  const postId = input.postId ?? null;
  const commentId = input.commentId ?? null;
  const storyId = input.storyId ?? null;
  const conversationId = input.conversationId ?? null;
  const dedupKey = buildNotificationDedupKey({
    type: input.type,
    postId,
    commentId,
    storyId,
    messageId: input.messageId ?? null,
  });

  const [inserted] = await deps.db
    .insert(notifications)
    .values({
      recipientId: input.recipientId,
      actorId: input.actorId,
      type: input.type,
      postId,
      commentId,
      storyId,
      conversationId,
      dedupKey,
      isRead: false,
      readAt: null,
    })
    .onConflictDoNothing()
    .returning();

  // Duplicate toggle-spam suppressed by PostgreSQL partial unique index: do not bump cache or push live event.
  if (!inserted) {
    return { created: false, notification: null };
  }

  await invalidateUnreadNotificationsCache(deps.redis, input.recipientId, {
    keyPrefix: deps.keyPrefix,
    logger,
  });

  const [unreadCount, actorRows, postRows, commentRows, storyRows] = await Promise.all([
    queryUnreadNotificationsCountFromDb(deps.db, input.recipientId),
    deps.db
      .select(PUBLIC_USER_COLUMNS)
      .from(users)
      .where(eq(users.id, input.actorId))
      .limit(1),
    postId
      ? deps.db
          .select({ id: posts.id, content: posts.content })
          .from(posts)
          .where(eq(posts.id, postId))
          .limit(1)
      : Promise.resolve([]),
    commentId
      ? deps.db
          .select({ id: comments.id, content: comments.content, deletedAt: comments.deletedAt })
          .from(comments)
          .where(eq(comments.id, commentId))
          .limit(1)
      : Promise.resolve([]),
    storyId && !input.storyExcerpt
      ? deps.db
          .select({ id: stories.id, textContent: stories.textContent })
          .from(stories)
          .where(eq(stories.id, storyId))
          .limit(1)
      : Promise.resolve([]),
  ]);

  await writeUnreadNotificationsCache(deps.redis, input.recipientId, unreadCount, {
    keyPrefix: deps.keyPrefix,
    logger,
  });

  const actorRow = actorRows[0];
  const actor: NotificationActorDto = actorRow
    ? {
        id: actorRow.id,
        name: actorRow.name,
        username: actorRow.username,
        image: actorRow.image,
      }
    : {
        id: input.actorId,
        name: 'User',
        username: 'user',
        image: null,
      };

  const postExcerpt = buildNotificationExcerpt(postRows[0]?.content);
  const commentRow = commentRows[0];
  const commentExcerpt =
    commentRow && commentRow.deletedAt === null
      ? buildNotificationExcerpt(commentRow.content)
      : null;
  const storyExcerpt = buildNotificationExcerpt(
    input.storyExcerpt ?? storyRows[0]?.textContent ?? null,
  );

  const createdAtIso = inserted.createdAt.toISOString();
  const dto: NotificationItemDto = {
    id: inserted.id,
    type: inserted.type,
    actor,
    postId: inserted.postId,
    commentId: inserted.commentId,
    storyId: inserted.storyId,
    conversationId: inserted.conversationId,
    postExcerpt,
    commentExcerpt,
    storyExcerpt,
    href: buildNotificationHref({
      type: inserted.type,
      actorUsername: actor.username,
      postId: inserted.postId,
      commentId: inserted.commentId,
      storyId: inserted.storyId,
      conversationId: inserted.conversationId,
    }),
    isRead: inserted.isRead,
    readAt: inserted.readAt ? inserted.readAt.toISOString() : null,
    createdAt: createdAtIso,
  };

  const realtimeEvent: RealtimeNotificationEvent = {
    recipientId: inserted.recipientId,
    unreadCount,
    notification: {
      id: inserted.id,
      recipientId: inserted.recipientId,
      actorId: inserted.actorId,
      actorName: actor.name,
      actorUsername: actor.username,
      actorImage: actor.image,
      type: inserted.type,
      postId: inserted.postId,
      commentId: inserted.commentId,
      storyId: inserted.storyId,
      conversationId: inserted.conversationId,
      postExcerpt,
      commentExcerpt,
      storyExcerpt,
      isRead: inserted.isRead,
      createdAt: createdAtIso,
    },
  };

  const publish =
    deps.publishNotification ??
    ((payload: RealtimeNotificationEvent) => {
      if (deps.redis && typeof deps.redis.publish === 'function') {
        return publishNotificationEvent(payload, {
          redis: deps.redis as RedisPublisherLike,
          logger,
        });
      }
      // If a caller explicitly passed `redis: null` (e.g. isolated DB-only test), skip global Redis.
      if (deps.redis === null) {
        return Promise.resolve(false);
      }
      return publishNotificationEvent(payload, { logger });
    });

  await publish(realtimeEvent);

  return {
    created: true,
    notification: dto,
    unreadCount,
  };
}

/**
 * Resilient post-commit wrapper used by social mutation services (`posts.ts`, `comments.ts`,
 * `friendships.ts`, `follows.ts`) so notification persistence runs deterministically while
 * never failing or rolling back an already-committed social mutation on transient errors.
 */
export async function createNotificationSafely(
  deps: NotificationServiceDeps,
  input: CreateNotificationInput,
): Promise<CreateNotificationResult> {
  const logger = deps.logger ?? defaultLogger;
  try {
    return await createNotification(deps, input);
  } catch (error) {
    logger.warn('Failed to persist or dispatch social notification', {
      type: input.type,
      recipientId: input.recipientId,
      actorId: input.actorId,
      error,
    });
    return { created: false, notification: null };
  }
}

/**
 * Lists cursor-paginated notifications for `viewerId` ordered by `(created_at DESC, id DESC)`.
 * Batch-hydrates actors (`PUBLIC_USER_COLUMNS`), visible post excerpts, and active comment excerpts
 * in constant query count (zero N+1 queries).
 */
export async function listNotifications(
  deps: Pick<NotificationServiceDeps, 'db' | 'redis' | 'keyPrefix' | 'logger'>,
  viewerId: string,
  options: ListNotificationsOptions = {},
): Promise<PaginatedNotificationsResponse> {
  const limit = Math.min(
    Math.max(1, options.limit ?? LIMITS.DEFAULT_PAGE_SIZE),
    LIMITS.MAX_PAGE_SIZE,
  );
  const filter: NotificationFilter = options.filter ?? 'all';
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const conditions = [eq(notifications.recipientId, viewerId)];
  if (filter === 'unread') {
    conditions.push(eq(notifications.isRead, false));
  }
  if (decodedCursor) {
    conditions.push(
      or(
        sql`${notifications.createdAt} < ${decodedCursor.timestampIso}::timestamptz`,
        and(
          sql`${notifications.createdAt} = ${decodedCursor.timestampIso}::timestamptz`,
          sql`${notifications.id} < ${decodedCursor.id}::uuid`,
        ),
      )!,
    );
  }

  const [entries, unreadCount] = await Promise.all([
    deps.db
      .select({
        notification: notifications,
        createdAtIso: sql<string>`to_char(${notifications.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1),
    getUnreadNotificationsCount(deps, viewerId),
  ]);

  const hasMore = entries.length > limit;
  const pageEntries = hasMore ? entries.slice(0, limit) : entries;

  if (pageEntries.length === 0) {
    return {
      items: [],
      nextCursor: null,
      unreadCount,
    };
  }

  const rows = pageEntries.map((entry) => entry.notification);
  const distinctActorIds = Array.from(new Set(rows.map((row) => row.actorId)));
  const distinctPostIds = Array.from(
    new Set(rows.map((row) => row.postId).filter((id): id is string => typeof id === 'string')),
  );
  const distinctCommentIds = Array.from(
    new Set(rows.map((row) => row.commentId).filter((id): id is string => typeof id === 'string')),
  );
  const distinctStoryIds = Array.from(
    new Set(rows.map((row) => row.storyId).filter((id): id is string => typeof id === 'string')),
  );

  const [actorRows, postRows, commentRows, storyRows, storyRingMap] = await Promise.all([
    deps.db
      .select(PUBLIC_USER_COLUMNS)
      .from(users)
      .where(inArray(users.id, distinctActorIds)),
    distinctPostIds.length > 0
      ? deps.db
          .select({
            id: posts.id,
            authorId: posts.authorId,
            visibility: posts.visibility,
            content: posts.content,
          })
          .from(posts)
          .where(inArray(posts.id, distinctPostIds))
      : Promise.resolve([]),
    distinctCommentIds.length > 0
      ? deps.db
          .select({
            id: comments.id,
            postId: comments.postId,
            content: comments.content,
            deletedAt: comments.deletedAt,
          })
          .from(comments)
          .where(inArray(comments.id, distinctCommentIds))
      : Promise.resolve([]),
    distinctStoryIds.length > 0
      ? deps.db
          .select({
            id: stories.id,
            authorId: stories.authorId,
            visibility: stories.visibility,
            textContent: stories.textContent,
          })
          .from(stories)
          .where(inArray(stories.id, distinctStoryIds))
      : Promise.resolve([]),
    getStoryRingStatusMap(deps.db, viewerId, distinctActorIds),
  ]);

  const normalizedViewer = normalizeId(viewerId);
  const hasOtherFriendsOnlyPost = postRows.some(
    (post) => post.visibility === 'FRIENDS' && normalizeId(post.authorId) !== normalizedViewer,
  );
  const friendIdSet = hasOtherFriendsOnlyPost
    ? new Set((await getAcceptedFriendIds(deps.db, normalizedViewer)).map(normalizeId))
    : new Set<string>();

  const actorMap = new Map<string, NotificationActorDto>();
  for (const row of actorRows) {
    actorMap.set(normalizeId(row.id), {
      id: row.id,
      name: row.name,
      username: row.username,
      image: row.image,
      storyRing: storyRingMap[row.id] ?? 'none',
    });
  }

  const visiblePostExcerptMap = new Map<string, string | null>();
  const postReadableSet = new Set<string>();
  for (const post of postRows) {
    const postAuthorNorm = normalizeId(post.authorId);
    const canSee =
      post.visibility === 'PUBLIC' ||
      postAuthorNorm === normalizedViewer ||
      (post.visibility === 'FRIENDS' && friendIdSet.has(postAuthorNorm));

    if (canSee) {
      const key = normalizeId(post.id);
      postReadableSet.add(key);
      visiblePostExcerptMap.set(key, buildNotificationExcerpt(post.content));
    }
  }

  const commentExcerptMap = new Map<string, string | null>();
  for (const comment of commentRows) {
    if (comment.deletedAt === null && postReadableSet.has(normalizeId(comment.postId))) {
      commentExcerptMap.set(normalizeId(comment.id), buildNotificationExcerpt(comment.content));
    }
  }

  const storyExcerptMap = new Map<string, string | null>();
  for (const story of storyRows) {
    const canSeeStory =
      story.visibility === 'PUBLIC' || normalizeId(story.authorId) === normalizedViewer;
    if (canSeeStory && story.textContent) {
      storyExcerptMap.set(normalizeId(story.id), buildNotificationExcerpt(story.textContent));
    }
  }

  const items: NotificationItemDto[] = rows.map((row) => {
    const actor = actorMap.get(normalizeId(row.actorId)) ?? {
      id: row.actorId,
      name: 'User',
      username: 'user',
      image: null,
    };

    const postExcerpt = row.postId ? (visiblePostExcerptMap.get(normalizeId(row.postId)) ?? null) : null;
    const commentExcerpt = row.commentId
      ? (commentExcerptMap.get(normalizeId(row.commentId)) ?? null)
      : null;
    const storyExcerpt = row.storyId ? (storyExcerptMap.get(normalizeId(row.storyId)) ?? null) : null;

    return {
      id: row.id,
      type: row.type,
      actor,
      postId: row.postId,
      commentId: row.commentId,
      storyId: row.storyId,
      conversationId: row.conversationId,
      postExcerpt,
      commentExcerpt,
      storyExcerpt,
      href: buildNotificationHref({
        type: row.type,
        actorUsername: actor.username,
        postId: row.postId,
        commentId: row.commentId,
        storyId: row.storyId,
        conversationId: row.conversationId,
      }),
      isRead: row.isRead,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  });

  const lastEntry = pageEntries[pageEntries.length - 1];
  const nextCursor =
    hasMore && lastEntry
      ? encodeTimestampCursor({
          timestamp: lastEntry.createdAtIso,
          id: lastEntry.notification.id,
        })
      : null;

  return {
    items,
    nextCursor,
    unreadCount,
  };
}

/**
 * Marks a single notification owned by `viewerId` as read (idempotent).
 * Enforces strict recipient ownership (`403 Forbidden` if owned by another user;
 * `404 Not Found` if missing) and invalidates the Redis unread badge cache.
 */
export async function markNotificationRead(
  deps: Pick<NotificationServiceDeps, 'db' | 'redis' | 'keyPrefix' | 'logger'>,
  viewerId: string,
  rawNotificationId: string,
): Promise<MarkNotificationReadResponse> {
  const parsedId = uuidSchema.safeParse(rawNotificationId);
  if (!parsedId.success) {
    throw AppError.badRequest('Invalid notification ID.');
  }

  const [existing] = await deps.db
    .select({
      id: notifications.id,
      recipientId: notifications.recipientId,
      isRead: notifications.isRead,
      readAt: notifications.readAt,
    })
    .from(notifications)
    .where(eq(notifications.id, parsedId.data))
    .limit(1);

  if (!existing) {
    throw AppError.notFound('Notification not found.');
  }

  if (normalizeId(existing.recipientId) !== normalizeId(viewerId)) {
    throw AppError.forbidden('You do not have permission to update this notification.');
  }

  let effectiveReadAt = existing.readAt ?? new Date();

  if (!existing.isRead) {
    const now = new Date();
    const [updated] = await deps.db
      .update(notifications)
      .set({
        isRead: true,
        readAt: now,
      })
      .where(and(eq(notifications.id, existing.id), eq(notifications.recipientId, viewerId)))
      .returning({ readAt: notifications.readAt });

    effectiveReadAt = updated?.readAt ?? now;

    await invalidateUnreadNotificationsCache(deps.redis, viewerId, {
      keyPrefix: deps.keyPrefix,
      logger: deps.logger,
    });
  }

  const unreadCount = await getUnreadNotificationsCount(deps, viewerId);
  return {
    id: existing.id,
    isRead: true,
    readAt: effectiveReadAt.toISOString(),
    unreadCount,
  };
}

/**
 * Marks all unread notifications for `viewerId` as read and resets the Redis unread cache.
 */
export async function markAllNotificationsRead(
  deps: Pick<NotificationServiceDeps, 'db' | 'redis' | 'keyPrefix' | 'logger'>,
  viewerId: string,
): Promise<MarkAllNotificationsReadResponse> {
  const now = new Date();
  const updatedRows = await deps.db
    .update(notifications)
    .set({
      isRead: true,
      readAt: now,
    })
    .where(and(eq(notifications.recipientId, viewerId), eq(notifications.isRead, false)))
    .returning({ id: notifications.id });

  await invalidateUnreadNotificationsCache(deps.redis, viewerId, {
    keyPrefix: deps.keyPrefix,
    logger: deps.logger,
  });

  await writeUnreadNotificationsCache(deps.redis, viewerId, 0, {
    keyPrefix: deps.keyPrefix,
    logger: deps.logger,
  });

  return {
    updatedCount: updatedRows.length,
    unreadCount: 0,
  };
}
