import {
  and,
  asc,
  type Database,
  desc,
  eq,
  friendships,
  isNotNull,
  ne,
  or,
  posts,
  PUBLIC_USER_COLUMNS,
  sql,
  users,
} from '@repo/db';
import {
  AppError,
  decodeRankedUserCursor,
  decodeTimestampCursor,
  encodeRankedUserCursor,
  encodeTimestampCursor,
  LIMITS,
  type UserSearchMatchRank,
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
import { hydratePosts } from './posts';
import {
  type DiscoverPeopleResponse,
  escapeLikePattern,
  normalizeUsernameSearchTerm,
  type SearchPostsResponse,
  type SearchUsersResponse,
} from './search-types';
import {
  getViewerRelationshipsMap,
  serializePublicUser,
  type ViewerRelationship,
} from './social-relationships';
import { getStoryRingStatusMap } from './story-rings';

export interface SearchServiceDeps {
  db: Database;
  redis?: RateLimitRedisEvaluator | null;
  keyPrefix?: string;
  logger?: Logger;
  rateLimitPolicy?: RateLimitPolicy;
}

export interface SearchUsersOptions {
  q: string;
  cursor?: string;
  limit?: number;
}

export interface SearchPostsOptions {
  q: string;
  cursor?: string;
  limit?: number;
}

export interface ListDiscoverPeopleOptions {
  cursor?: string;
  limit?: number;
}

function clampPageLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return LIMITS.DEFAULT_PAGE_SIZE;
  }
  return Math.max(1, Math.min(LIMITS.MAX_PAGE_SIZE, Math.floor(limit)));
}

function normalizeQueryOrThrow(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length < LIMITS.SEARCH_QUERY_MIN_LENGTH ||
    trimmed.length > LIMITS.SEARCH_QUERY_MAX_LENGTH
  ) {
    throw AppError.badRequest(
      `Search query must be between ${LIMITS.SEARCH_QUERY_MIN_LENGTH} and ${LIMITS.SEARCH_QUERY_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function toMatchRank(value: unknown): UserSearchMatchRank {
  const numeric = Number(value);
  if (numeric === 0 || numeric === 1 || numeric === 2) {
    return numeric;
  }
  return 2;
}

function defaultRelationship(targetUserId: string, viewerId: string): ViewerRelationship {
  const normalizedTarget = targetUserId.toLowerCase();
  const normalizedViewer = viewerId.toLowerCase();
  return {
    targetUserId: normalizedTarget,
    friendshipStatus: normalizedTarget === normalizedViewer ? 'SELF' : 'NONE',
    isFollowing: false,
    isFollowedBy: false,
  };
}

/**
 * Applies optional Redis sliding-window rate limiting for `GET /api/search`.
 * Configured with `failureMode: 'open'` by default so transient Redis outages never
 * block search reads.
 */
export async function enforceSearchRateLimit(
  deps: Pick<SearchServiceDeps, 'redis' | 'keyPrefix' | 'logger' | 'rateLimitPolicy'>,
  viewerId: string,
): Promise<void> {
  if (!deps.redis) {
    return;
  }

  const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.search;
  const result = await checkRateLimit(deps.redis, policy, viewerId.trim().toLowerCase(), {
    keyPrefix: deps.keyPrefix,
    logger: deps.logger ?? createLogger('search'),
  });

  if (!result.allowed) {
    throw AppError.rateLimited(result.retryAfterSeconds, buildRateLimitHeaders(result));
  }
}

/**
 * Searches registered users by partial display name or username via PostgreSQL
 * `pg_trgm` GIN indexes (`users_name_trgm_idx`, `users_username_trgm_idx`).
 *
 * Security invariants:
 * - Strictly selects `PUBLIC_USER_COLUMNS` (never queries or returns `email`).
 * - Escapes LIKE wildcards (`\`, `%`, `_`) with `ESCAPE '\'`.
 * - Orders deterministically by match quality tier + `(created_at DESC, id DESC)`
 *   using zero-OFFSET keyset cursor pagination.
 * - Hydrates viewer relationships in constant query count (`<= 3` total queries).
 */
export async function searchUsers(
  deps: Pick<SearchServiceDeps, 'db'>,
  viewerId: string,
  options: SearchUsersOptions,
): Promise<SearchUsersResponse> {
  const query = normalizeQueryOrThrow(options.q);
  const limit = clampPageLimit(options.limit);
  const normalizedViewer = viewerId.trim().toLowerCase();
  const decodedCursor = options.cursor ? decodeRankedUserCursor(options.cursor) : null;

  const usernameTerm = normalizeUsernameSearchTerm(query);
  const rawEscaped = escapeLikePattern(query);
  const usernameEscaped = escapeLikePattern(usernameTerm);

  const rawContains = `%${rawEscaped}%`;
  const usernameContains = `%${usernameEscaped}%`;
  const rawPrefix = `${rawEscaped}%`;
  const usernamePrefix = `${usernameEscaped}%`;

  const matchRankExpr = sql<number>`CASE
    WHEN lower(${users.username}) = lower(${usernameTerm}) THEN 0
    WHEN lower(${users.username}) LIKE lower(${usernamePrefix}) ESCAPE '\\'
      OR lower(${users.name}) LIKE lower(${rawPrefix}) ESCAPE '\\' THEN 1
    ELSE 2
  END`;

  const matchPredicate = or(
    sql`${users.name} ILIKE ${rawContains} ESCAPE '\\'`,
    sql`${users.username} ILIKE ${usernameContains} ESCAPE '\\'`,
  );

  const cursorPredicate = decodedCursor
    ? sql`(${matchRankExpr} > ${decodedCursor.rank}
        OR (${matchRankExpr} = ${decodedCursor.rank}
          AND (${users.createdAt} < ${decodedCursor.timestampIso}::timestamptz
            OR (${users.createdAt} = ${decodedCursor.timestampIso}::timestamptz
              AND ${users.id} < ${decodedCursor.id}::uuid))))`
    : undefined;

  const whereClause = cursorPredicate ? and(matchPredicate, cursorPredicate) : matchPredicate;

  const rows = await deps.db
    .select({
      ...PUBLIC_USER_COLUMNS,
      matchRank: matchRankExpr,
      createdAtIso: sql<string>`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(users)
    .where(whereClause)
    .orderBy(asc(matchRankExpr), desc(users.createdAt), desc(users.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const pageUserIds = pageRows.map((row) => row.id);
  const [relationshipMap, storyRingMap] = await Promise.all([
    getViewerRelationshipsMap(deps.db, normalizedViewer, pageUserIds),
    getStoryRingStatusMap(deps.db, normalizedViewer, pageUserIds),
  ]);

  const items = pageRows.map((row) => ({
    user: serializePublicUser(row, storyRingMap[row.id] ?? 'none'),
    relationship:
      relationshipMap.get(row.id.toLowerCase()) ?? defaultRelationship(row.id, normalizedViewer),
  }));

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeRankedUserCursor({
          rank: toMatchRank(lastRow.matchRank),
          timestamp: lastRow.createdAtIso,
          id: lastRow.id,
        })
      : null;

  return {
    tab: 'users',
    query,
    items,
    nextCursor,
  };
}

/**
 * Searches `PUBLIC` posts by content via PostgreSQL's partial GIN trigram index
 * (`posts_public_content_trgm_idx WHERE visibility = 'PUBLIC'`).
 *
 * Security invariants:
 * - Unconditionally filters `posts.visibility = 'PUBLIC'` — NEVER returns `FRIENDS`
 *   or `ONLY_ME` posts even when the caller is the post author or an accepted friend.
 * - Escapes LIKE wildcards (`\`, `%`, `_`) with `ESCAPE '\'`.
 * - Hydrates results in constant query count via `hydratePosts` (enforcing `PUBLIC`
 *   on embedded shared posts as well).
 */
export async function searchPublicPosts(
  deps: Pick<SearchServiceDeps, 'db'>,
  viewerId: string,
  options: SearchPostsOptions,
): Promise<SearchPostsResponse> {
  const query = normalizeQueryOrThrow(options.q);
  const limit = clampPageLimit(options.limit);
  const normalizedViewer = viewerId.trim().toLowerCase();
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const rawContains = `%${escapeLikePattern(query)}%`;

  const conditions = [
    eq(posts.visibility, 'PUBLIC'),
    isNotNull(posts.content),
    sql`${posts.content} ILIKE ${rawContains} ESCAPE '\\'`,
  ];

  if (decodedCursor) {
    conditions.push(
      sql`(${posts.createdAt} < ${decodedCursor.timestampIso}::timestamptz OR (${posts.createdAt} = ${decodedCursor.timestampIso}::timestamptz AND ${posts.id} < ${decodedCursor.id}::uuid))`,
    );
  }

  const rows = await deps.db
    .select({
      id: posts.id,
      authorId: posts.authorId,
      content: posts.content,
      visibility: posts.visibility,
      isShare: posts.isShare,
      sharedPostId: posts.sharedPostId,
      editedAt: posts.editedAt,
      createdAt: posts.createdAt,
      updatedAt: posts.updatedAt,
      createdAtIso: sql<string>`to_char(${posts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(posts)
    .where(and(...conditions))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const hydrated = await hydratePosts(deps.db, pageRows, normalizedViewer);

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeTimestampCursor({
          timestamp: lastRow.createdAtIso,
          id: lastRow.id,
        })
      : null;

  return {
    tab: 'posts',
    query,
    items: hydrated,
    nextCursor,
  };
}

/**
 * Returns suggested registered accounts for Discover People, excluding:
 * 1. `viewerId` (self), and
 * 2. Any user who currently has an `ACCEPTED` friendship or `PENDING` friend request
 *    (incoming or outgoing) with `viewerId`.
 *
 * Follows remain strictly independent (`ADR-004`): users the viewer follows without
 * a friendship/request remain eligible with hydrated `isFollowing: true`.
 */
export async function listDiscoverPeople(
  deps: Pick<SearchServiceDeps, 'db'>,
  viewerId: string,
  options: ListDiscoverPeopleOptions = {},
): Promise<DiscoverPeopleResponse> {
  const limit = clampPageLimit(options.limit);
  const normalizedViewer = viewerId.trim().toLowerCase();
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const conditions = [
    ne(users.id, normalizedViewer),
    sql`NOT EXISTS (
      SELECT 1 FROM ${friendships}
      WHERE (${friendships.userLowId} = ${normalizedViewer}::uuid AND ${friendships.userHighId} = ${users.id})
         OR (${friendships.userHighId} = ${normalizedViewer}::uuid AND ${friendships.userLowId} = ${users.id})
    )`,
  ];

  if (decodedCursor) {
    conditions.push(
      sql`(${users.createdAt} < ${decodedCursor.timestampIso}::timestamptz OR (${users.createdAt} = ${decodedCursor.timestampIso}::timestamptz AND ${users.id} < ${decodedCursor.id}::uuid))`,
    );
  }

  const rows = await deps.db
    .select({
      ...PUBLIC_USER_COLUMNS,
      createdAtIso: sql<string>`to_char(${users.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(users)
    .where(and(...conditions))
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;

  const pageUserIds = pageRows.map((row) => row.id);
  const [relationshipMap, storyRingMap] = await Promise.all([
    getViewerRelationshipsMap(deps.db, normalizedViewer, pageUserIds),
    getStoryRingStatusMap(deps.db, normalizedViewer, pageUserIds),
  ]);

  const items = pageRows.map((row) => ({
    user: serializePublicUser(row, storyRingMap[row.id] ?? 'none'),
    relationship:
      relationshipMap.get(row.id.toLowerCase()) ?? defaultRelationship(row.id, normalizedViewer),
  }));

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeTimestampCursor({
          timestamp: lastRow.createdAtIso,
          id: lastRow.id,
        })
      : null;

  return {
    items,
    nextCursor,
  };
}
