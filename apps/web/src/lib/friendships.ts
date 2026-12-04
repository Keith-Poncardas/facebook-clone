import {
  and,
  count,
  type Database,
  desc,
  eq,
  friendships,
  inArray,
  lt,
  ne,
  or,
  PUBLIC_USER_COLUMNS,
  sql,
  users,
} from '@repo/db';
import {
  AppError,
  decodeTimestampCursor,
  encodeTimestampCursor,
  type FriendRequestDirection,
  LIMITS,
} from '@repo/shared';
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
  canonicalUserPair,
  getViewerRelationship,
  getViewerRelationshipsMap,
  type PaginatedSocialList,
  serializePublicUser,
  type SocialListItem,
  type ViewerRelationship,
} from './social-relationships';
import { getStoryRingStatusMap } from './story-rings';

export type SocialRedisClientLike = Pick<BetterAuthRedisClientLike, 'del'> &
  Partial<RateLimitRedisEvaluator> &
  NotificationRedisClientLike;

export interface FriendshipServiceDeps {
  db: Database;
  redis?: SocialRedisClientLike | null;
  keyPrefix?: string;
  logger?: Logger;
  rateLimitPolicy?: RateLimitPolicy;
}

export type SendFriendRequestAction = 'REQUEST_SENT' | 'AUTO_ACCEPTED' | 'ALREADY_PENDING';

export interface SendFriendRequestResult {
  action: SendFriendRequestAction;
  autoAccepted: boolean;
  relationship: ViewerRelationship;
}

export interface FriendMutationResult {
  relationship: ViewerRelationship;
}

export interface PendingFriendRequestsList extends PaginatedSocialList {
  direction: FriendRequestDirection;
  counts: {
    incoming: number;
    outgoing: number;
  };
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

async function invalidatePairProfiles(
  deps: Pick<FriendshipServiceDeps, 'redis' | 'keyPrefix' | 'logger'>,
  usernames: Array<string | null>,
): Promise<void> {
  if (!deps.redis) {
    return;
  }
  const valid = usernames.filter((u): u is string => typeof u === 'string' && u.length > 0);
  if (valid.length === 0) {
    return;
  }
  await invalidateProfileCache(deps.redis, valid, {
    keyPrefix: deps.keyPrefix,
    logger: deps.logger,
  });
}

/**
 * Sends a friend request from `actorId` to `targetUserId` using canonical pair ordering.
 * Atomically promotes a pending reciprocal request from `targetUserId` into an `ACCEPTED`
 * friendship without duplicate rows, even under simultaneous concurrent requests.
 * Strictly NEVER creates, modifies, or deletes rows in `follows`.
 */
export async function sendFriendRequest(
  deps: FriendshipServiceDeps,
  actorId: string,
  targetUserId: string,
): Promise<SendFriendRequestResult> {
  const [lowId, highId] = canonicalUserPair(actorId, targetUserId);
  const logger = deps.logger ?? createLogger('friendships');

  if (deps.redis && typeof deps.redis.eval === 'function') {
    const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.friendRequests;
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

  const { actorUsername, targetUsername } = await lookupPairUsernames(
    deps.db,
    actorId,
    targetUserId,
  );
  if (!targetUsername) {
    throw AppError.notFound('Target user not found.');
  }

  const outcome = await deps.db.transaction(async (tx) => {
    const now = new Date();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const [inserted] = await tx
        .insert(friendships)
        .values({
          userLowId: lowId,
          userHighId: highId,
          requesterId: actorId,
          status: 'PENDING',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: [friendships.userLowId, friendships.userHighId] })
        .returning({
          id: friendships.id,
          status: friendships.status,
          requesterId: friendships.requesterId,
        });

      if (inserted) {
        return { action: 'REQUEST_SENT' as const, autoAccepted: false };
      }

      const [existing] = await tx
        .select({
          id: friendships.id,
          status: friendships.status,
          requesterId: friendships.requesterId,
        })
        .from(friendships)
        .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
        .for('update');

      if (!existing) {
        // Concurrent inserter rolled back before committing; retry insert once.
        continue;
      }

      if (existing.status === 'ACCEPTED') {
        throw AppError.conflict('You are already friends with this user.');
      }

      if (existing.requesterId.toLowerCase() === actorId.toLowerCase()) {
        return { action: 'ALREADY_PENDING' as const, autoAccepted: false };
      }

      await tx
        .update(friendships)
        .set({
          status: 'ACCEPTED',
          acceptedAt: now,
          updatedAt: now,
        })
        .where(eq(friendships.id, existing.id));

      return { action: 'AUTO_ACCEPTED' as const, autoAccepted: true };
    }

    throw AppError.conflict('Unable to process friend request due to concurrent update.');
  });

  if (outcome.autoAccepted) {
    await invalidatePairProfiles(deps, [actorUsername, targetUsername]);
  }

  if (outcome.action === 'REQUEST_SENT') {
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
        type: 'FRIEND_REQUEST',
      },
    );
  } else if (outcome.action === 'AUTO_ACCEPTED') {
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
        type: 'FRIEND_ACCEPT',
      },
    );
  }

  const relationship = await getViewerRelationship(deps.db, actorId, targetUserId);
  return {
    action: outcome.action,
    autoAccepted: outcome.autoAccepted,
    relationship,
  };
}

/**
 * Accepts an incoming pending friend request sent by `requesterUserId`.
 * Rejects attempts by the sender to accept their own outgoing request (`403 Forbidden`).
 * Strictly NEVER creates, modifies, or deletes rows in `follows`.
 */
export async function acceptFriendRequest(
  deps: FriendshipServiceDeps,
  actorId: string,
  requesterUserId: string,
): Promise<FriendMutationResult> {
  const [lowId, highId] = canonicalUserPair(actorId, requesterUserId);

  await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: friendships.id,
        status: friendships.status,
        requesterId: friendships.requesterId,
      })
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
      .for('update');

    if (!existing) {
      throw AppError.notFound('Pending friend request not found.');
    }

    if (existing.status === 'ACCEPTED') {
      throw AppError.conflict('You are already friends with this user.');
    }

    if (existing.requesterId.toLowerCase() === actorId.toLowerCase()) {
      throw AppError.forbidden('You cannot accept a friend request you sent.');
    }

    const now = new Date();
    await tx
      .update(friendships)
      .set({
        status: 'ACCEPTED',
        acceptedAt: now,
        updatedAt: now,
      })
      .where(eq(friendships.id, existing.id));
  });

  const { actorUsername, targetUsername } = await lookupPairUsernames(
    deps.db,
    actorId,
    requesterUserId,
  );
  await invalidatePairProfiles(deps, [actorUsername, targetUsername]);

  await createNotificationSafely(
    {
      db: deps.db,
      redis: deps.redis ?? null,
      keyPrefix: deps.keyPrefix,
      logger: deps.logger,
    },
    {
      recipientId: requesterUserId,
      actorId,
      type: 'FRIEND_ACCEPT',
    },
  );

  const relationship = await getViewerRelationship(deps.db, actorId, requesterUserId);
  return { relationship };
}

/**
 * Rejects and deletes an incoming pending friend request sent by `requesterUserId`.
 * Rejects attempts by the sender to reject their own outgoing request (`403 Forbidden`).
 */
export async function rejectFriendRequest(
  deps: FriendshipServiceDeps,
  actorId: string,
  requesterUserId: string,
): Promise<FriendMutationResult> {
  const [lowId, highId] = canonicalUserPair(actorId, requesterUserId);

  await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: friendships.id,
        status: friendships.status,
        requesterId: friendships.requesterId,
      })
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
      .for('update');

    if (!existing || existing.status !== 'PENDING') {
      throw AppError.notFound('Pending friend request not found.');
    }

    if (existing.requesterId.toLowerCase() === actorId.toLowerCase()) {
      throw AppError.forbidden('You cannot reject an outgoing friend request; cancel it instead.');
    }

    await tx.delete(friendships).where(eq(friendships.id, existing.id));
  });

  const relationship = await getViewerRelationship(deps.db, actorId, requesterUserId);
  return { relationship };
}

/**
 * Cancels and deletes an outgoing pending friend request sent by `actorId` to `targetUserId`.
 * Rejects attempts by the recipient to cancel the sender's request (`403 Forbidden`).
 */
export async function cancelFriendRequest(
  deps: FriendshipServiceDeps,
  actorId: string,
  targetUserId: string,
): Promise<FriendMutationResult> {
  const [lowId, highId] = canonicalUserPair(actorId, targetUserId);

  await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: friendships.id,
        status: friendships.status,
        requesterId: friendships.requesterId,
      })
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
      .for('update');

    if (!existing || existing.status !== 'PENDING') {
      throw AppError.notFound('Outgoing friend request not found.');
    }

    if (existing.requesterId.toLowerCase() !== actorId.toLowerCase()) {
      throw AppError.forbidden('You cannot cancel an incoming friend request; reject it instead.');
    }

    await tx.delete(friendships).where(eq(friendships.id, existing.id));
  });

  const relationship = await getViewerRelationship(deps.db, actorId, targetUserId);
  return { relationship };
}

/**
 * Removes an accepted mutual friendship between `actorId` and `targetUserId`.
 * Strictly NEVER touches `follows` rows.
 */
export async function unfriendUser(
  deps: FriendshipServiceDeps,
  actorId: string,
  targetUserId: string,
): Promise<FriendMutationResult> {
  const [lowId, highId] = canonicalUserPair(actorId, targetUserId);

  await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: friendships.id,
        status: friendships.status,
      })
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
      .for('update');

    if (!existing || existing.status !== 'ACCEPTED') {
      throw AppError.notFound('Friendship not found.');
    }

    await tx.delete(friendships).where(eq(friendships.id, existing.id));
  });

  const { actorUsername, targetUsername } = await lookupPairUsernames(
    deps.db,
    actorId,
    targetUserId,
  );
  await invalidatePairProfiles(deps, [actorUsername, targetUsername]);

  const relationship = await getViewerRelationship(deps.db, actorId, targetUserId);
  return { relationship };
}

/**
 * Cursor-paginated list of accepted friends for `targetUserId`, strictly projecting
 * `PUBLIC_USER_COLUMNS` and batch-hydrating optional viewer relationship metadata.
 */
export async function listUserFriends(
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

  const sortTimestampExpr = sql`COALESCE(${friendships.acceptedAt}, ${friendships.createdAt})`;
  const sortTimestampIsoExpr = sql<string>`to_char((${sortTimestampExpr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

  const conditions = [
    eq(friendships.status, 'ACCEPTED'),
    or(eq(friendships.userLowId, normalizedTarget), eq(friendships.userHighId, normalizedTarget)),
  ];

  if (parsedCursor) {
    conditions.push(
      or(
        sql`${sortTimestampExpr} < ${parsedCursor.timestampIso}::timestamptz`,
        and(
          sql`${sortTimestampExpr} = ${parsedCursor.timestampIso}::timestamptz`,
          lt(friendships.id, parsedCursor.id),
        ),
      )!,
    );
  }

  const rows = await db
    .select({
      id: friendships.id,
      userLowId: friendships.userLowId,
      userHighId: friendships.userHighId,
      acceptedAt: friendships.acceptedAt,
      createdAt: friendships.createdAt,
      sortTimestampIso: sortTimestampIsoExpr,
    })
    .from(friendships)
    .where(and(...conditions))
    .orderBy(desc(sortTimestampExpr), desc(friendships.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  if (pageRows.length === 0) {
    return { items: [], nextCursor: null };
  }

  const peerIds = pageRows.map((row) =>
    row.userLowId.toLowerCase() === normalizedTarget ? row.userHighId : row.userLowId,
  );

  const [userRows, relationshipMap, storyRingMap] = await Promise.all([
    db.select(PUBLIC_USER_COLUMNS).from(users).where(inArray(users.id, peerIds)),
    options.viewerId
      ? getViewerRelationshipsMap(db, options.viewerId, peerIds)
      : Promise.resolve(null),
    getStoryRingStatusMap(db, options.viewerId ?? null, peerIds),
  ]);

  const userById = new Map(
    userRows.map((u) => [u.id.toLowerCase(), serializePublicUser(u, storyRingMap[u.id] ?? 'none')]),
  );

  const items: SocialListItem[] = [];
  for (const row of pageRows) {
    const peerId =
      row.userLowId.toLowerCase() === normalizedTarget ? row.userHighId : row.userLowId;
    const summary = userById.get(peerId.toLowerCase());
    if (!summary) {
      continue;
    }

    const connectedDate = row.acceptedAt ?? row.createdAt;
    const item: SocialListItem = {
      user: summary,
      connectedAt: connectedDate.toISOString(),
    };
    if (relationshipMap) {
      item.relationship = relationshipMap.get(peerId.toLowerCase());
    }
    items.push(item);
  }

  const lastRow = pageRows[pageRows.length - 1]!;
  const nextCursor = hasMore
    ? encodeTimestampCursor({ timestamp: lastRow.sortTimestampIso, id: lastRow.id })
    : null;

  return { items, nextCursor };
}

/**
 * Cursor-paginated list of incoming or outgoing pending friend requests for `userId`,
 * plus incoming/outgoing pending counts for `/friends` tab badges.
 */
export async function listPendingFriendRequests(
  db: Pick<Database, 'select'>,
  userId: string,
  options: {
    direction?: FriendRequestDirection;
    cursor?: string;
    limit?: number;
  } = {},
): Promise<PendingFriendRequestsList> {
  const normalizedUser = userId.trim().toLowerCase();
  const direction: FriendRequestDirection = options.direction ?? 'incoming';
  const limit = Math.min(Math.max(options.limit ?? LIMITS.DEFAULT_PAGE_SIZE, 1), LIMITS.MAX_PAGE_SIZE);
  const parsedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const createdAtIsoExpr = sql<string>`to_char(${friendships.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

  const incomingPredicate = and(
    eq(friendships.status, 'PENDING'),
    or(eq(friendships.userLowId, normalizedUser), eq(friendships.userHighId, normalizedUser)),
    ne(friendships.requesterId, normalizedUser),
  );
  const outgoingPredicate = and(
    eq(friendships.status, 'PENDING'),
    eq(friendships.requesterId, normalizedUser),
  );

  const basePredicate = direction === 'incoming' ? incomingPredicate : outgoingPredicate;
  const conditions = [basePredicate];

  if (parsedCursor) {
    conditions.push(
      or(
        sql`${friendships.createdAt} < ${parsedCursor.timestampIso}::timestamptz`,
        and(
          sql`${friendships.createdAt} = ${parsedCursor.timestampIso}::timestamptz`,
          lt(friendships.id, parsedCursor.id),
        ),
      )!,
    );
  }

  const [rows, incomingAgg, outgoingAgg] = await Promise.all([
    db
      .select({
        id: friendships.id,
        userLowId: friendships.userLowId,
        userHighId: friendships.userHighId,
        createdAt: friendships.createdAt,
        createdAtIso: createdAtIsoExpr,
      })
      .from(friendships)
      .where(and(...conditions))
      .orderBy(desc(friendships.createdAt), desc(friendships.id))
      .limit(limit + 1),
    db.select({ value: count() }).from(friendships).where(incomingPredicate),
    db.select({ value: count() }).from(friendships).where(outgoingPredicate),
  ]);

  const counts = {
    incoming: Number(incomingAgg[0]?.value ?? 0),
    outgoing: Number(outgoingAgg[0]?.value ?? 0),
  };

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  if (pageRows.length === 0) {
    return { items: [], nextCursor: null, direction, counts };
  }

  const peerIds = pageRows.map((row) =>
    row.userLowId.toLowerCase() === normalizedUser ? row.userHighId : row.userLowId,
  );

  const [userRows, relationshipMap, storyRingMap] = await Promise.all([
    db.select(PUBLIC_USER_COLUMNS).from(users).where(inArray(users.id, peerIds)),
    getViewerRelationshipsMap(db, normalizedUser, peerIds),
    getStoryRingStatusMap(db, normalizedUser, peerIds),
  ]);

  const userById = new Map(
    userRows.map((u) => [u.id.toLowerCase(), serializePublicUser(u, storyRingMap[u.id] ?? 'none')]),
  );

  const items: SocialListItem[] = [];
  for (const row of pageRows) {
    const peerId =
      row.userLowId.toLowerCase() === normalizedUser ? row.userHighId : row.userLowId;
    const summary = userById.get(peerId.toLowerCase());
    if (!summary) {
      continue;
    }

    items.push({
      user: summary,
      connectedAt: row.createdAt.toISOString(),
      relationship: relationshipMap.get(peerId.toLowerCase()),
    });
  }

  const lastRow = pageRows[pageRows.length - 1]!;
  const nextCursor = hasMore
    ? encodeTimestampCursor({ timestamp: lastRow.createdAtIso, id: lastRow.id })
    : null;

  return { items, nextCursor, direction, counts };
}
