import {
  and,
  type Database,
  desc,
  eq,
  follows,
  inArray,
  lt,
  or,
  PUBLIC_USER_COLUMNS,
  sql,
  users,
} from '@repo/db';
import { AppError, decodeTimestampCursor, encodeTimestampCursor, LIMITS } from '@repo/shared';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  createLogger,
  type Logger,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
  type RateLimitRedisEvaluator,
} from '@repo/shared/server';
import { type BetterAuthRedisClientLike } from './auth-storage';
import { createNotificationSafely, type NotificationRedisClientLike } from './notifications';
import { invalidateProfileCache } from './session-cache';
import {
  getViewerRelationship,
  getViewerRelationshipsMap,
  type PaginatedSocialList,
  serializePublicUser,
  type SocialListItem,
  type ViewerRelationship,
} from './social-relationships';
import { getStoryRingStatusMap } from './story-rings';

export type FollowRedisClientLike = Pick<BetterAuthRedisClientLike, 'del'> &
  Partial<RateLimitRedisEvaluator> &
  NotificationRedisClientLike;

export interface FollowServiceDeps {
  db: Database;
  redis?: FollowRedisClientLike | null;
  keyPrefix?: string;
  logger?: Logger;
  rateLimitPolicy?: RateLimitPolicy;
}

export interface FollowResult {
  following: true;
  created: boolean;
  relationship: ViewerRelationship;
}

export interface UnfollowResult {
  following: false;
  removed: boolean;
  relationship: ViewerRelationship;
}

function assertNotSelf(actorId: string, targetUserId: string): void {
  if (actorId.trim().toLowerCase() === targetUserId.trim().toLowerCase()) {
    throw AppError.badRequest('You cannot follow or unfollow yourself.');
  }
}

async function lookupPairUsernames(
  db: Pick<Database, 'select'>,
  actorId: string,
  targetUserId: string,
): Promise<{ actorUsername: string | null; targetUsername: string | null }> {
  const rows = await db
    .select({ id: users.id, username: users.username })
    .from(users)
    .where(inArray(users.id, [actorId, targetUserId]));

  let actorUsername: string | null = null;
  let targetUsername: string | null = null;
  for (const row of rows) {
    if (row.id.toLowerCase() === actorId.toLowerCase()) {
      actorUsername = row.username;
    } else if (row.id.toLowerCase() === targetUserId.toLowerCase()) {
      targetUsername = row.username;
    }
  }
  return { actorUsername, targetUsername };
}

async function enforceFollowRateLimit(
  deps: FollowServiceDeps,
  actorId: string,
  logger: Logger,
): Promise<void> {
  if (!deps.redis || typeof deps.redis.eval !== 'function') {
    return;
  }

  const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.followsToggle;
  const rl = await checkRateLimit(
    deps.redis as RateLimitRedisEvaluator,
    policy,
    actorId.toLowerCase(),
    { keyPrefix: deps.keyPrefix, logger },
  );
  if (!rl.allowed) {
    throw AppError.rateLimited(rl.retryAfterSeconds, buildRateLimitHeaders(rl));
  }
}

/**
 * Creates a one-way follow from `actorId` to `targetUserId` (idempotent).
 * Strictly NEVER creates, modifies, or deletes rows in `friendships`.
 */
export async function followUser(
  deps: FollowServiceDeps,
  actorId: string,
  targetUserId: string,
): Promise<FollowResult> {
  assertNotSelf(actorId, targetUserId);
  const logger = deps.logger ?? createLogger('follows');

  await enforceFollowRateLimit(deps, actorId, logger);

  const { actorUsername, targetUsername } = await lookupPairUsernames(
    deps.db,
    actorId,
    targetUserId,
  );
  if (!targetUsername) {
    throw AppError.notFound('Target user not found.');
  }

  const [inserted] = await deps.db
    .insert(follows)
    .values({
      followerId: actorId,
      followingId: targetUserId,
      createdAt: new Date(),
    })
    .onConflictDoNothing({ target: [follows.followerId, follows.followingId] })
    .returning({ followerId: follows.followerId });

  const created = Boolean(inserted);
  if (created && deps.redis) {
    const names = [actorUsername, targetUsername].filter((u): u is string => Boolean(u));
    await invalidateProfileCache(deps.redis, names, {
      keyPrefix: deps.keyPrefix,
      logger,
    });
  }

  if (created) {
    await createNotificationSafely(
      {
        db: deps.db,
        redis: deps.redis ?? null,
        keyPrefix: deps.keyPrefix,
        logger,
      },
      {
        recipientId: targetUserId,
        actorId,
        type: 'NEW_FOLLOWER',
      },
    );
  }

  const relationship = await getViewerRelationship(deps.db, actorId, targetUserId);
  return {
    following: true,
    created,
    relationship,
  };
}

/**
 * Removes a one-way follow from `actorId` to `targetUserId` (idempotent).
 * Strictly NEVER creates, modifies, or deletes rows in `friendships`.
 */
export async function unfollowUser(
  deps: FollowServiceDeps,
  actorId: string,
  targetUserId: string,
): Promise<UnfollowResult> {
  assertNotSelf(actorId, targetUserId);
  const logger = deps.logger ?? createLogger('follows');

  await enforceFollowRateLimit(deps, actorId, logger);

  const [deleted] = await deps.db
    .delete(follows)
    .where(and(eq(follows.followerId, actorId), eq(follows.followingId, targetUserId)))
    .returning({ followerId: follows.followerId });

  const removed = Boolean(deleted);
  if (removed && deps.redis) {
    const { actorUsername, targetUsername } = await lookupPairUsernames(
      deps.db,
      actorId,
      targetUserId,
    );
    const names = [actorUsername, targetUsername].filter((u): u is string => Boolean(u));
    await invalidateProfileCache(deps.redis, names, {
      keyPrefix: deps.keyPrefix,
      logger,
    });
  }

  const relationship = await getViewerRelationship(deps.db, actorId, targetUserId);
  return {
    following: false,
    removed,
    relationship,
  };
}

/**
 * Cursor-paginated list of followers of `targetUserId`, strictly projecting
 * `PUBLIC_USER_COLUMNS` and batch-hydrating optional viewer relationships.
 */
export async function listUserFollowers(
  db: Pick<Database, 'select'>,
  targetUserId: string,
  options: {
    cursor?: string;
    limit?: number;
    viewerId?: string | null;
  } = {},
): Promise<PaginatedSocialList> {
  const normalizedTarget = targetUserId.trim().toLowerCase();
  const limit = Math.min(Math.max(options.limit ?? LIMITS.DEFAULT_PAGE_SIZE, 1), LIMITS.MAX_PAGE_SIZE);
  const parsedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const createdAtIsoExpr = sql<string>`to_char(${follows.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

  const conditions = [eq(follows.followingId, normalizedTarget)];
  if (parsedCursor) {
    conditions.push(
      or(
        sql`${follows.createdAt} < ${parsedCursor.timestampIso}::timestamptz`,
        and(
          sql`${follows.createdAt} = ${parsedCursor.timestampIso}::timestamptz`,
          lt(follows.followerId, parsedCursor.id),
        ),
      )!,
    );
  }

  const rows = await db
    .select({
      followerId: follows.followerId,
      followedAt: follows.createdAt,
      followedAtIso: createdAtIsoExpr,
      user: PUBLIC_USER_COLUMNS,
    })
    .from(follows)
    .innerJoin(users, eq(follows.followerId, users.id))
    .where(and(...conditions))
    .orderBy(desc(follows.createdAt), desc(follows.followerId))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  if (pageRows.length === 0) {
    return { items: [], nextCursor: null };
  }

  const followerIds = pageRows.map((row) => row.followerId);
  const [relationshipMap, storyRingMap] = await Promise.all([
    options.viewerId
      ? getViewerRelationshipsMap(db, options.viewerId, followerIds)
      : Promise.resolve(null),
    getStoryRingStatusMap(db, options.viewerId ?? null, followerIds),
  ]);

  const items: SocialListItem[] = pageRows.map((row) => {
    const item: SocialListItem = {
      user: serializePublicUser(row.user, storyRingMap[row.user.id] ?? 'none'),
      connectedAt: row.followedAt.toISOString(),
    };
    if (relationshipMap) {
      item.relationship = relationshipMap.get(row.followerId.toLowerCase());
    }
    return item;
  });

  const lastRow = pageRows[pageRows.length - 1]!;
  const nextCursor = hasMore
    ? encodeTimestampCursor({ timestamp: lastRow.followedAtIso, id: lastRow.followerId })
    : null;

  return { items, nextCursor };
}

/**
 * Cursor-paginated list of accounts followed by `targetUserId`, strictly projecting
 * `PUBLIC_USER_COLUMNS` and batch-hydrating optional viewer relationships.
 */
export async function listUserFollowing(
  db: Pick<Database, 'select'>,
  targetUserId: string,
  options: {
    cursor?: string;
    limit?: number;
    viewerId?: string | null;
  } = {},
): Promise<PaginatedSocialList> {
  const normalizedTarget = targetUserId.trim().toLowerCase();
  const limit = Math.min(Math.max(options.limit ?? LIMITS.DEFAULT_PAGE_SIZE, 1), LIMITS.MAX_PAGE_SIZE);
  const parsedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const createdAtIsoExpr = sql<string>`to_char(${follows.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

  const conditions = [eq(follows.followerId, normalizedTarget)];
  if (parsedCursor) {
    conditions.push(
      or(
        sql`${follows.createdAt} < ${parsedCursor.timestampIso}::timestamptz`,
        and(
          sql`${follows.createdAt} = ${parsedCursor.timestampIso}::timestamptz`,
          lt(follows.followingId, parsedCursor.id),
        ),
      )!,
    );
  }

  const rows = await db
    .select({
      followingId: follows.followingId,
      followedAt: follows.createdAt,
      followedAtIso: createdAtIsoExpr,
      user: PUBLIC_USER_COLUMNS,
    })
    .from(follows)
    .innerJoin(users, eq(follows.followingId, users.id))
    .where(and(...conditions))
    .orderBy(desc(follows.createdAt), desc(follows.followingId))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  if (pageRows.length === 0) {
    return { items: [], nextCursor: null };
  }

  const followingIds = pageRows.map((row) => row.followingId);
  const [relationshipMap, storyRingMap] = await Promise.all([
    options.viewerId
      ? getViewerRelationshipsMap(db, options.viewerId, followingIds)
      : Promise.resolve(null),
    getStoryRingStatusMap(db, options.viewerId ?? null, followingIds),
  ]);

  const items: SocialListItem[] = pageRows.map((row) => {
    const item: SocialListItem = {
      user: serializePublicUser(row.user, storyRingMap[row.user.id] ?? 'none'),
      connectedAt: row.followedAt.toISOString(),
    };
    if (relationshipMap) {
      item.relationship = relationshipMap.get(row.followingId.toLowerCase());
    }
    return item;
  });

  const lastRow = pageRows[pageRows.length - 1]!;
  const nextCursor = hasMore
    ? encodeTimestampCursor({ timestamp: lastRow.followedAtIso, id: lastRow.followingId })
    : null;

  return { items, nextCursor };
}
