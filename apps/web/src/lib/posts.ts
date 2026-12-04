import {
  and,
  asc,
  comments,
  count,
  type Database,
  desc,
  eq,
  inArray,
  isNull,
  mediaAssets,
  or,
  postLikes,
  posts,
  PUBLIC_USER_COLUMNS,
  sql,
  users,
} from '@repo/db';
import {
  AppError,
  decodeTimestampCursor,
  encodeTimestampCursor,
  LIMITS,
  type PostVisibility,
  usernameSchema,
  uuidSchema,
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
import {
  type CloudinaryBatchDeleteResult,
  deleteCloudinaryAssetsBestEffort,
} from './cloudinary';
import { syncPostMediaAttachments } from './media-assets';
import { createNotificationSafely, type NotificationRedisClientLike } from './notifications';
import {
  type PaginatedPostsResponse,
  type PostAuthorDto,
  type PostDto,
  type PostLikeMutationResult,
  type PostMediaDto,
  type SharedPostState,
  type SharePostMutationResult,
} from './post-types';
import { invalidateProfileCache } from './session-cache';
import {
  areAcceptedFriends,
  getAcceptedFriendIds,
  getFollowingIds,
} from './social-relationships';
import { getStoryRingStatusMap } from './story-rings';

export type PostsRedisClientLike = Pick<BetterAuthRedisClientLike, 'del'> &
  Partial<RateLimitRedisEvaluator> &
  NotificationRedisClientLike;

export interface PostServiceDeps {
  db: Database;
  redis?: PostsRedisClientLike | null;
  keyPrefix?: string;
  logger?: Logger;
  rateLimitPolicy?: RateLimitPolicy;
  deleteAssets?: (publicIds: readonly string[]) => Promise<CloudinaryBatchDeleteResult>;
}

export interface CreatePostServiceInput {
  content?: string | null;
  visibility?: PostVisibility;
  mediaAssetIds?: readonly string[];
}

export interface UpdatePostServiceInput {
  content?: string | null;
  visibility?: PostVisibility;
  mediaAssetIds?: readonly string[];
}

export interface DeletePostServiceResult {
  deleted: true;
  postId: string;
  removedPublicIds: string[];
}

export interface ListUserPostsOptions {
  cursor?: string;
  limit?: number;
}

export interface ListNewsfeedOptions {
  cursor?: string;
  limit?: number;
}

export interface SharePostServiceInput {
  content?: string | null;
  visibility?: PostVisibility;
}

type RawPostRow = typeof posts.$inferSelect;

function normalizePostContent(content: string | null | undefined): string | null {
  if (typeof content !== 'string') {
    return null;
  }
  const trimmed = content.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function lookupAuthorUsername(
  db: Pick<Database, 'select'>,
  authorId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ username: users.username })
    .from(users)
    .where(eq(users.id, authorId))
    .limit(1);
  return row?.username ?? null;
}

async function invalidateAuthorProfileCache(
  deps: Pick<PostServiceDeps, 'redis' | 'keyPrefix' | 'logger'>,
  username: string | null,
): Promise<void> {
  if (!deps.redis || !username) {
    return;
  }
  await invalidateProfileCache(deps.redis, [username], {
    keyPrefix: deps.keyPrefix,
    logger: deps.logger,
  });
}

/**
 * Determines which post visibilities `viewerId` is allowed to read on `authorId`'s profile.
 * - Owner: PUBLIC, FRIENDS, ONLY_ME
 * - Accepted friend (mutual `friendships.status = 'ACCEPTED'`): PUBLIC, FRIENDS
 * - Unauthenticated or non-friend (including one-way followers): PUBLIC only
 */
export async function getAllowedPostVisibilities(
  db: Pick<Database, 'select'>,
  viewerId: string | null | undefined,
  authorId: string,
): Promise<PostVisibility[]> {
  const normalizedViewer = viewerId?.trim().toLowerCase() ?? null;
  const normalizedAuthor = authorId.trim().toLowerCase();

  if (!normalizedViewer) {
    return ['PUBLIC'];
  }

  if (normalizedViewer === normalizedAuthor) {
    return ['PUBLIC', 'FRIENDS', 'ONLY_ME'];
  }

  const isFriend = await areAcceptedFriends(db, normalizedViewer, normalizedAuthor);
  return isFriend ? ['PUBLIC', 'FRIENDS'] : ['PUBLIC'];
}

/**
 * Authoritative single-post visibility gate.
 * Strictly NEVER grants `FRIENDS` access via one-way `follows`.
 */
export async function canViewerSeePost(
  db: Pick<Database, 'select'>,
  viewerId: string | null | undefined,
  post: Pick<RawPostRow, 'authorId' | 'visibility'>,
): Promise<boolean> {
  if (post.visibility === 'PUBLIC') {
    return true;
  }

  const normalizedViewer = viewerId?.trim().toLowerCase() ?? null;
  if (!normalizedViewer) {
    return false;
  }

  if (normalizedViewer === post.authorId.trim().toLowerCase()) {
    return true;
  }

  if (post.visibility === 'FRIENDS') {
    return areAcceptedFriends(db, normalizedViewer, post.authorId);
  }

  return false;
}

/**
 * Hydrates an ordered slice of raw `posts` rows into `PostDto[]` in constant query count
 * (zero N+1 queries). Author objects strictly project `PUBLIC_USER_COLUMNS`, attached
 * `media_assets` omit `cloudinaryPublicId`, `viewerHasLiked` is resolved in one batched lookup,
 * and `sharedPost` strictly enforces `visibility === 'PUBLIC'` (stripping all original metadata
 * into `{ status: 'UNAVAILABLE' }` whenever an original post was deleted or restricted).
 */
export async function hydratePosts(
  db: Pick<Database, 'select'>,
  rawPosts: readonly RawPostRow[],
  viewerId: string | null | undefined,
): Promise<PostDto[]> {
  if (rawPosts.length === 0) {
    return [];
  }

  const normalizedViewer = viewerId?.trim().toLowerCase() ?? null;
  const topLevelPostIds = rawPosts.map((row) => row.id);

  // 1. Batch-fetch referenced shared original posts (if any) and retain PUBLIC rows only.
  const referencedSharedIds = Array.from(
    new Set(
      rawPosts
        .filter((row) => row.isShare && typeof row.sharedPostId === 'string')
        .map((row) => row.sharedPostId as string),
    ),
  );

  const referencedSharedRows =
    referencedSharedIds.length > 0
      ? await db
          .select({
            id: posts.id,
            authorId: posts.authorId,
            content: posts.content,
            visibility: posts.visibility,
            editedAt: posts.editedAt,
            createdAt: posts.createdAt,
          })
          .from(posts)
          .where(inArray(posts.id, referencedSharedIds))
      : [];

  const availableSharedPostById = new Map<
    string,
    {
      id: string;
      authorId: string;
      content: string | null;
      editedAt: Date | null;
      createdAt: Date;
    }
  >();

  for (const refRow of referencedSharedRows) {
    if (refRow.visibility === 'PUBLIC') {
      availableSharedPostById.set(refRow.id.toLowerCase(), {
        id: refRow.id,
        authorId: refRow.authorId,
        content: refRow.content,
        editedAt: refRow.editedAt,
        createdAt: refRow.createdAt,
      });
    }
  }

  const availableSharedPosts = Array.from(availableSharedPostById.values());

  const distinctAuthorIds = Array.from(
    new Set([
      ...rawPosts.map((row) => row.authorId),
      ...availableSharedPosts.map((row) => row.authorId),
    ]),
  );

  const allMediaPostIds = Array.from(
    new Set([...topLevelPostIds, ...availableSharedPosts.map((row) => row.id)]),
  );

  // 2. Batch-fetch authors, media, engagement counts, viewer's like state, and story ring status in parallel.
  const [
    authorRows,
    mediaRows,
    likeCounts,
    commentCounts,
    shareCounts,
    viewerLikeRows,
    storyRingMap,
  ] = await Promise.all([
      db
        .select(PUBLIC_USER_COLUMNS)
        .from(users)
        .where(inArray(users.id, distinctAuthorIds)),
      db
        .select({
          id: mediaAssets.id,
          attachedPostId: mediaAssets.attachedPostId,
          secureUrl: mediaAssets.secureUrl,
          mimeType: mediaAssets.mimeType,
          width: mediaAssets.width,
          height: mediaAssets.height,
          displayOrder: mediaAssets.displayOrder,
        })
        .from(mediaAssets)
        .where(inArray(mediaAssets.attachedPostId, allMediaPostIds))
        .orderBy(asc(mediaAssets.displayOrder)),
      db
        .select({
          postId: postLikes.postId,
          value: count(),
        })
        .from(postLikes)
        .where(inArray(postLikes.postId, topLevelPostIds))
        .groupBy(postLikes.postId),
      db
        .select({
          postId: comments.postId,
          value: count(),
        })
        .from(comments)
        .where(and(inArray(comments.postId, topLevelPostIds), isNull(comments.deletedAt)))
        .groupBy(comments.postId),
      db
        .select({
          sharedPostId: posts.sharedPostId,
          value: count(),
        })
        .from(posts)
        .where(inArray(posts.sharedPostId, topLevelPostIds))
        .groupBy(posts.sharedPostId),
      normalizedViewer
        ? db
            .select({ postId: postLikes.postId })
            .from(postLikes)
            .where(
              and(eq(postLikes.userId, normalizedViewer), inArray(postLikes.postId, topLevelPostIds)),
            )
        : Promise.resolve([]),
      getStoryRingStatusMap(db, normalizedViewer, distinctAuthorIds),
    ]);

  const authorById = new Map<string, PostAuthorDto>(
    authorRows.map((row) => [
      row.id.toLowerCase(),
      {
        id: row.id,
        name: row.name,
        username: row.username,
        image: row.image,
        storyRing: storyRingMap[row.id] ?? 'none',
      },
    ]),
  );

  const mediaByPostId = new Map<string, PostMediaDto[]>();
  for (const row of mediaRows) {
    if (!row.attachedPostId) {
      continue;
    }
    const key = row.attachedPostId.toLowerCase();
    const list = mediaByPostId.get(key) ?? [];
    list.push({
      id: row.id,
      secureUrl: row.secureUrl,
      mimeType: row.mimeType,
      width: row.width,
      height: row.height,
      displayOrder: row.displayOrder ?? list.length,
    });
    mediaByPostId.set(key, list);
  }

  const likesByPostId = new Map<string, number>(
    likeCounts.map((row) => [row.postId.toLowerCase(), Number(row.value)]),
  );
  const commentsByPostId = new Map<string, number>(
    commentCounts.map((row) => [row.postId.toLowerCase(), Number(row.value)]),
  );
  const sharesByPostId = new Map<string, number>();
  for (const row of shareCounts) {
    if (row.sharedPostId) {
      sharesByPostId.set(row.sharedPostId.toLowerCase(), Number(row.value));
    }
  }
  const viewerLikedPostIds = new Set<string>(viewerLikeRows.map((row) => row.postId.toLowerCase()));

  const hydrated: PostDto[] = [];
  for (const row of rawPosts) {
    const author = authorById.get(row.authorId.toLowerCase());
    if (!author) {
      continue;
    }
    const postKey = row.id.toLowerCase();

    let resolvedSharedPostId: string | null = null;
    let resolvedSharedPost: SharedPostState | null = null;

    if (row.isShare) {
      const candidateOriginal = row.sharedPostId
        ? availableSharedPostById.get(row.sharedPostId.toLowerCase())
        : undefined;
      const originalAuthor = candidateOriginal
        ? authorById.get(candidateOriginal.authorId.toLowerCase())
        : undefined;

      if (candidateOriginal && originalAuthor) {
        resolvedSharedPostId = candidateOriginal.id;
        resolvedSharedPost = {
          status: 'AVAILABLE',
          post: {
            id: candidateOriginal.id,
            author: originalAuthor,
            content: candidateOriginal.content,
            visibility: 'PUBLIC',
            media: mediaByPostId.get(candidateOriginal.id.toLowerCase()) ?? [],
            editedAt: candidateOriginal.editedAt ? candidateOriginal.editedAt.toISOString() : null,
            createdAt: candidateOriginal.createdAt.toISOString(),
          },
        };
      } else {
        // Strip non-public / deleted original IDs and metadata completely.
        resolvedSharedPostId = null;
        resolvedSharedPost = { status: 'UNAVAILABLE' };
      }
    }

    hydrated.push({
      id: row.id,
      author,
      content: row.content,
      visibility: row.visibility,
      isShare: row.isShare,
      sharedPostId: resolvedSharedPostId,
      sharedPost: resolvedSharedPost,
      media: mediaByPostId.get(postKey) ?? [],
      counts: {
        likes: likesByPostId.get(postKey) ?? 0,
        comments: commentsByPostId.get(postKey) ?? 0,
        shares: sharesByPostId.get(postKey) ?? 0,
      },
      viewerHasLiked: viewerLikedPostIds.has(postKey),
      isAuthor: Boolean(normalizedViewer && row.authorId.toLowerCase() === normalizedViewer),
      editedAt: row.editedAt ? row.editedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  }

  return hydrated;
}

/**
 * Creates a new original post with optional text (<= 5,000 chars) and/or up to 4 owned
 * `POST_IMAGE` `media_assets` inside a single DB transaction.
 * Enforces `RATE_LIMIT_POLICIES.postsCreate` and invalidates Redis profile cache when `PUBLIC`.
 */
export async function createPost(
  deps: PostServiceDeps,
  actorId: string,
  input: CreatePostServiceInput,
): Promise<PostDto> {
  const logger = deps.logger ?? createLogger('posts');
  const normalizedContent = normalizePostContent(input.content);
  const visibility: PostVisibility = input.visibility ?? 'PUBLIC';
  const assetIds = input.mediaAssetIds ?? [];

  if (!normalizedContent && assetIds.length === 0) {
    throw AppError.badRequest('Post must contain text or at least one image.');
  }

  if (normalizedContent && normalizedContent.length > LIMITS.POST_CONTENT_MAX_LENGTH) {
    throw AppError.badRequest(
      `Post content must be at most ${LIMITS.POST_CONTENT_MAX_LENGTH} characters.`,
    );
  }

  if (deps.redis && typeof deps.redis.eval === 'function') {
    const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.postsCreate;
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

  const inserted = await deps.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(posts)
      .values({
        authorId: actorId,
        content: normalizedContent,
        visibility,
        isShare: false,
        sharedPostId: null,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create post.');
    }

    if (assetIds.length > 0) {
      await syncPostMediaAttachments(tx, {
        postId: created.id,
        ownerId: actorId,
        assetIds,
      });
    }

    return created;
  });

  if (inserted.visibility === 'PUBLIC') {
    const authorUsername = await lookupAuthorUsername(deps.db, actorId);
    await invalidateAuthorProfileCache(deps, authorUsername);
  }

  const [hydrated] = await hydratePosts(deps.db, [inserted], actorId);
  if (!hydrated) {
    throw new Error('Failed to load created post.');
  }
  return hydrated;
}

/**
 * Fetches a single post by UUID if and only if `viewerId` is authorized to view it.
 * Returns `null` for invalid UUIDs, nonexistent rows, and unauthorized non-public posts
 * to prevent private-post existence oracle leaks.
 */
export async function getPostByIdForViewer(
  deps: Pick<PostServiceDeps, 'db'>,
  rawPostId: string,
  viewerId: string | null | undefined,
): Promise<PostDto | null> {
  const parsedId = uuidSchema.safeParse(rawPostId);
  if (!parsedId.success) {
    return null;
  }

  const [postRow] = await deps.db
    .select()
    .from(posts)
    .where(eq(posts.id, parsedId.data))
    .limit(1);

  if (!postRow) {
    return null;
  }

  const allowed = await canViewerSeePost(deps.db, viewerId, postRow);
  if (!allowed) {
    return null;
  }

  const [hydrated] = await hydratePosts(deps.db, [postRow], viewerId);
  return hydrated ?? null;
}

/**
 * Updates an existing post's text, visibility, and/or attached images (`mediaAssetIds`).
 * Strictly enforces author ownership (`403 Forbidden` for non-authors), preserves the
 * non-empty post invariant, deletes dropped `media_assets` transactionally, and runs
 * best-effort Cloudinary cleanup post-commit.
 */
export async function updatePost(
  deps: PostServiceDeps,
  actorId: string,
  rawPostId: string,
  input: UpdatePostServiceInput,
): Promise<PostDto> {
  const parsedId = uuidSchema.safeParse(rawPostId);
  if (!parsedId.success) {
    throw AppError.notFound('Post not found.');
  }

  if (
    input.content === undefined &&
    input.visibility === undefined &&
    input.mediaAssetIds === undefined
  ) {
    throw AppError.badRequest('At least one post field must be provided for update.');
  }

  const deleteAssets =
    deps.deleteAssets ?? ((publicIds) => deleteCloudinaryAssetsBestEffort(publicIds, { logger: deps.logger }));

  const { updatedPost, previousVisibility, removedPublicIds } = await deps.db.transaction(
    async (tx) => {
      const [existing] = await tx
        .select()
        .from(posts)
        .where(eq(posts.id, parsedId.data))
        .limit(1);

      if (!existing) {
        throw AppError.notFound('Post not found.');
      }

      if (existing.authorId.toLowerCase() !== actorId.trim().toLowerCase()) {
        throw AppError.forbidden('You do not have permission to edit this post.');
      }

      const nextContent =
        input.content !== undefined ? normalizePostContent(input.content) : existing.content;

      if (nextContent && nextContent.length > LIMITS.POST_CONTENT_MAX_LENGTH) {
        throw AppError.badRequest(
          `Post content must be at most ${LIMITS.POST_CONTENT_MAX_LENGTH} characters.`,
        );
      }

      if (existing.isShare && input.mediaAssetIds !== undefined && input.mediaAssetIds.length > 0) {
        throw AppError.badRequest('Shared posts cannot have attached images.');
      }

      let resultingMediaCount: number;
      if (input.mediaAssetIds !== undefined) {
        resultingMediaCount = input.mediaAssetIds.length;
      } else {
        const [attachedAgg] = await tx
          .select({ value: count() })
          .from(mediaAssets)
          .where(eq(mediaAssets.attachedPostId, existing.id));
        resultingMediaCount = Number(attachedAgg?.value ?? 0);
      }

      if (!nextContent && resultingMediaCount === 0 && !existing.isShare) {
        throw AppError.badRequest('Post must contain text or at least one image.');
      }

      let droppedPublicIds: string[] = [];
      if (input.mediaAssetIds !== undefined) {
        const synced = await syncPostMediaAttachments(tx, {
          postId: existing.id,
          ownerId: actorId,
          assetIds: input.mediaAssetIds,
        });
        droppedPublicIds = synced.removedPublicIds;
      }

      const now = new Date();
      const nextVisibility = input.visibility ?? existing.visibility;

      const [updated] = await tx
        .update(posts)
        .set({
          content: nextContent,
          visibility: nextVisibility,
          editedAt: now,
          updatedAt: now,
        })
        .where(eq(posts.id, existing.id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update post.');
      }

      return {
        updatedPost: updated,
        previousVisibility: existing.visibility,
        removedPublicIds: droppedPublicIds,
      };
    },
  );

  if (removedPublicIds.length > 0) {
    await deleteAssets(removedPublicIds);
  }

  if (
    previousVisibility !== updatedPost.visibility &&
    (previousVisibility === 'PUBLIC' || updatedPost.visibility === 'PUBLIC')
  ) {
    const authorUsername = await lookupAuthorUsername(deps.db, actorId);
    await invalidateAuthorProfileCache(deps, authorUsername);
  }

  const [hydrated] = await hydratePosts(deps.db, [updatedPost], actorId);
  if (!hydrated) {
    throw new Error('Failed to load updated post.');
  }
  return hydrated;
}

/**
 * Deletes an existing post (strictly author-only; non-authors receive `403 Forbidden`),
 * cascades attached `media_assets`, `post_likes`, and `comments` in PostgreSQL, triggers
 * post-commit best-effort Cloudinary asset deletion, and invalidates profile cache if `PUBLIC`.
 */
export async function deletePost(
  deps: PostServiceDeps,
  actorId: string,
  rawPostId: string,
): Promise<DeletePostServiceResult> {
  const parsedId = uuidSchema.safeParse(rawPostId);
  if (!parsedId.success) {
    throw AppError.notFound('Post not found.');
  }

  const deleteAssets =
    deps.deleteAssets ?? ((publicIds) => deleteCloudinaryAssetsBestEffort(publicIds, { logger: deps.logger }));

  const { deletedVisibility, removedPublicIds } = await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: posts.id,
        authorId: posts.authorId,
        visibility: posts.visibility,
      })
      .from(posts)
      .where(eq(posts.id, parsedId.data))
      .limit(1);

    if (!existing) {
      throw AppError.notFound('Post not found.');
    }

    if (existing.authorId.toLowerCase() !== actorId.trim().toLowerCase()) {
      throw AppError.forbidden('You do not have permission to delete this post.');
    }

    const attachedMedia = await tx
      .select({ cloudinaryPublicId: mediaAssets.cloudinaryPublicId })
      .from(mediaAssets)
      .where(eq(mediaAssets.attachedPostId, existing.id));

    await tx.delete(posts).where(eq(posts.id, existing.id));

    return {
      deletedVisibility: existing.visibility,
      removedPublicIds: attachedMedia.map((row) => row.cloudinaryPublicId),
    };
  });

  if (removedPublicIds.length > 0) {
    await deleteAssets(removedPublicIds);
  }

  if (deletedVisibility === 'PUBLIC') {
    const authorUsername = await lookupAuthorUsername(deps.db, actorId);
    await invalidateAuthorProfileCache(deps, authorUsername);
  }

  return {
    deleted: true,
    postId: parsedId.data,
    removedPublicIds,
  };
}

/**
 * Cursor-paginated reverse-chronological profile timeline for `targetUsername`,
 * filtered strictly to visibilities the viewer is authorized to read.
 * Uses PostgreSQL microsecond-precision UTC timestamps in keyset cursors so
 * consecutive pages never skip or duplicate posts.
 */
export async function listUserPosts(
  deps: Pick<PostServiceDeps, 'db'>,
  rawUsername: string,
  viewerId: string | null | undefined,
  options: ListUserPostsOptions = {},
): Promise<PaginatedPostsResponse> {
  const normalizedUsername = rawUsername.trim().toLowerCase();
  if (!usernameSchema.safeParse(normalizedUsername).success) {
    throw AppError.notFound('User not found.');
  }

  const [targetUser] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, normalizedUsername))
    .limit(1);

  if (!targetUser) {
    throw AppError.notFound('User not found.');
  }

  const limit = Math.min(Math.max(1, options.limit ?? 10), LIMITS.MAX_PAGE_SIZE);
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;
  const allowedVisibilities = await getAllowedPostVisibilities(deps.db, viewerId, targetUser.id);

  const conditions = [
    eq(posts.authorId, targetUser.id),
    inArray(posts.visibility, allowedVisibilities),
  ];

  if (decodedCursor) {
    conditions.push(
      or(
        sql`${posts.createdAt} < ${decodedCursor.timestampIso}::timestamptz`,
        and(
          sql`${posts.createdAt} = ${decodedCursor.timestampIso}::timestamptz`,
          sql`${posts.id} < ${decodedCursor.id}::uuid`,
        ),
      )!,
    );
  }

  const rows = await deps.db
    .select({
      post: posts,
      createdAtIso: sql<string>`to_char(${posts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(posts)
    .where(and(...conditions))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageEntries = hasMore ? rows.slice(0, limit) : rows;
  const items = await hydratePosts(
    deps.db,
    pageEntries.map((entry) => entry.post),
    viewerId,
  );

  const lastEntry = pageEntries[pageEntries.length - 1];
  const nextCursor =
    hasMore && lastEntry
      ? encodeTimestampCursor({ timestamp: lastEntry.createdAtIso, id: lastEntry.post.id })
      : null;

  return {
    items,
    nextCursor,
  };
}

/**
 * Reverse-chronological cursor-paginated Newsfeed for an authenticated viewer:
 * - Viewer's own posts (PUBLIC, FRIENDS, ONLY_ME)
 * - Accepted friends' posts (PUBLIC, FRIENDS)
 * - Followed non-friends' posts (PUBLIC only)
 * Authors who are both friends and followed are matched once (zero duplicates).
 */
export async function listNewsfeedPosts(
  deps: Pick<PostServiceDeps, 'db'>,
  viewerId: string,
  options: ListNewsfeedOptions = {},
): Promise<PaginatedPostsResponse> {
  const normalizedViewer = viewerId.trim().toLowerCase();
  const limit = Math.min(
    Math.max(1, options.limit ?? LIMITS.DEFAULT_PAGE_SIZE),
    LIMITS.MAX_PAGE_SIZE,
  );
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const [friendIds, followingIds] = await Promise.all([
    getAcceptedFriendIds(deps.db, normalizedViewer),
    getFollowingIds(deps.db, normalizedViewer),
  ]);

  const friendIdSet = new Set(friendIds.map((id) => id.toLowerCase()));
  const followedNonFriendIds = Array.from(
    new Set(
      followingIds.filter((id) => {
        const lower = id.toLowerCase();
        return lower !== normalizedViewer && !friendIdSet.has(lower);
      }),
    ),
  );

  const feedScopeBranches = [eq(posts.authorId, viewerId)];

  if (friendIds.length > 0) {
    feedScopeBranches.push(
      and(inArray(posts.authorId, friendIds), inArray(posts.visibility, ['PUBLIC', 'FRIENDS']))!,
    );
  }

  if (followedNonFriendIds.length > 0) {
    feedScopeBranches.push(
      and(inArray(posts.authorId, followedNonFriendIds), eq(posts.visibility, 'PUBLIC'))!,
    );
  }

  const conditions = [or(...feedScopeBranches)!];

  if (decodedCursor) {
    conditions.push(
      or(
        sql`${posts.createdAt} < ${decodedCursor.timestampIso}::timestamptz`,
        and(
          sql`${posts.createdAt} = ${decodedCursor.timestampIso}::timestamptz`,
          sql`${posts.id} < ${decodedCursor.id}::uuid`,
        ),
      )!,
    );
  }

  const rows = await deps.db
    .select({
      post: posts,
      createdAtIso: sql<string>`to_char(${posts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(posts)
    .where(and(...conditions))
    .orderBy(desc(posts.createdAt), desc(posts.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageEntries = hasMore ? rows.slice(0, limit) : rows;
  const items = await hydratePosts(
    deps.db,
    pageEntries.map((entry) => entry.post),
    viewerId,
  );

  const lastEntry = pageEntries[pageEntries.length - 1];
  const nextCursor =
    hasMore && lastEntry
      ? encodeTimestampCursor({ timestamp: lastEntry.createdAtIso, id: lastEntry.post.id })
      : null;

  return {
    items,
    nextCursor,
  };
}

async function enforcePostRateLimit(
  deps: Pick<PostServiceDeps, 'redis' | 'keyPrefix' | 'logger' | 'rateLimitPolicy'>,
  defaultPolicy: RateLimitPolicy,
  actorId: string,
): Promise<void> {
  if (!deps.redis || typeof deps.redis.eval !== 'function') {
    return;
  }
  const logger = deps.logger ?? createLogger('posts');
  const policy = deps.rateLimitPolicy ?? defaultPolicy;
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

async function countPostLikes(db: Pick<Database, 'select'>, postId: string): Promise<number> {
  const [agg] = await db
    .select({ value: count() })
    .from(postLikes)
    .where(eq(postLikes.postId, postId));
  return Number(agg?.value ?? 0);
}

/**
 * Idempotently records a Like on `rawPostId` for `actorId`.
 * Enforces post visibility (`canViewerSeePost`) and returns `404 Not Found` for invalid,
 * missing, or unauthorized posts to avoid existence oracle leaks.
 */
export async function likePost(
  deps: PostServiceDeps,
  actorId: string,
  rawPostId: string,
): Promise<PostLikeMutationResult> {
  await enforcePostRateLimit(deps, RATE_LIMIT_POLICIES.postLikesToggle, actorId);

  const parsedId = uuidSchema.safeParse(rawPostId);
  if (!parsedId.success) {
    throw AppError.notFound('Post not found.');
  }

  const [postRow] = await deps.db
    .select({
      id: posts.id,
      authorId: posts.authorId,
      visibility: posts.visibility,
    })
    .from(posts)
    .where(eq(posts.id, parsedId.data))
    .limit(1);

  if (!postRow || !(await canViewerSeePost(deps.db, actorId, postRow))) {
    throw AppError.notFound('Post not found.');
  }

  const [insertedLike] = await deps.db
    .insert(postLikes)
    .values({
      postId: postRow.id,
      userId: actorId,
    })
    .onConflictDoNothing({
      target: [postLikes.postId, postLikes.userId],
    })
    .returning({ postId: postLikes.postId });

  if (insertedLike) {
    await createNotificationSafely(
      {
        db: deps.db,
        redis: deps.redis ?? null,
        keyPrefix: deps.keyPrefix,
        logger: deps.logger,
      },
      {
        recipientId: postRow.authorId,
        actorId,
        type: 'POST_LIKE',
        postId: postRow.id,
      },
    );
  }

  const likesCount = await countPostLikes(deps.db, postRow.id);
  return {
    postId: postRow.id,
    liked: true,
    likesCount,
  };
}

/**
 * Idempotently removes a Like on `rawPostId` for `actorId`.
 * Enforces post visibility (`canViewerSeePost`) and returns `404 Not Found` for invalid,
 * missing, or unauthorized posts.
 */
export async function unlikePost(
  deps: PostServiceDeps,
  actorId: string,
  rawPostId: string,
): Promise<PostLikeMutationResult> {
  await enforcePostRateLimit(deps, RATE_LIMIT_POLICIES.postLikesToggle, actorId);

  const parsedId = uuidSchema.safeParse(rawPostId);
  if (!parsedId.success) {
    throw AppError.notFound('Post not found.');
  }

  const [postRow] = await deps.db
    .select({
      id: posts.id,
      authorId: posts.authorId,
      visibility: posts.visibility,
    })
    .from(posts)
    .where(eq(posts.id, parsedId.data))
    .limit(1);

  if (!postRow || !(await canViewerSeePost(deps.db, actorId, postRow))) {
    throw AppError.notFound('Post not found.');
  }

  await deps.db
    .delete(postLikes)
    .where(and(eq(postLikes.postId, postRow.id), eq(postLikes.userId, actorId)));

  const likesCount = await countPostLikes(deps.db, postRow.id);
  return {
    postId: postRow.id,
    liked: false,
    likesCount,
  };
}

/**
 * Creates an in-app Repost / Quote-Share of a `PUBLIC` post (`is_share = true`,
 * `shared_post_id = resolvedOriginal.id`).
 * - Strictly rejects sharing any non-public (`FRIENDS`/`ONLY_ME`) post with `403 Forbidden`.
 * - Resolves resharing a share 1-level deep to the underlying original post (returning `404`
 *   if the original was deleted or `403` if the original is no longer `PUBLIC`).
 * - Enforces `RATE_LIMIT_POLICIES.postsCreate` and invalidates profile cache when `PUBLIC`.
 */
export async function sharePost(
  deps: PostServiceDeps,
  actorId: string,
  rawTargetPostId: string,
  input: SharePostServiceInput = {},
): Promise<SharePostMutationResult> {
  const normalizedContent = normalizePostContent(input.content);
  const visibility: PostVisibility = input.visibility ?? 'PUBLIC';

  if (normalizedContent && normalizedContent.length > LIMITS.POST_CONTENT_MAX_LENGTH) {
    throw AppError.badRequest(
      `Post content must be at most ${LIMITS.POST_CONTENT_MAX_LENGTH} characters.`,
    );
  }

  await enforcePostRateLimit(deps, RATE_LIMIT_POLICIES.postsCreate, actorId);

  const parsedId = uuidSchema.safeParse(rawTargetPostId);
  if (!parsedId.success) {
    throw AppError.notFound('Post not found.');
  }

  const [targetRow] = await deps.db
    .select({
      id: posts.id,
      authorId: posts.authorId,
      visibility: posts.visibility,
      isShare: posts.isShare,
      sharedPostId: posts.sharedPostId,
    })
    .from(posts)
    .where(eq(posts.id, parsedId.data))
    .limit(1);

  if (!targetRow) {
    throw AppError.notFound('Post not found.');
  }

  let resolvedOriginal: { id: string; authorId: string; visibility: PostVisibility };

  if (targetRow.isShare) {
    const canSeeWrapper = await canViewerSeePost(deps.db, actorId, targetRow);
    if (!canSeeWrapper) {
      throw AppError.notFound('Post not found.');
    }

    if (!targetRow.sharedPostId) {
      throw AppError.notFound('Original post is no longer available to share.');
    }

    const [originalRow] = await deps.db
      .select({
        id: posts.id,
        authorId: posts.authorId,
        visibility: posts.visibility,
      })
      .from(posts)
      .where(eq(posts.id, targetRow.sharedPostId))
      .limit(1);

    if (!originalRow) {
      throw AppError.notFound('Original post is no longer available to share.');
    }

    resolvedOriginal = originalRow;
  } else {
    resolvedOriginal = {
      id: targetRow.id,
      authorId: targetRow.authorId,
      visibility: targetRow.visibility,
    };
  }

  if (resolvedOriginal.visibility !== 'PUBLIC') {
    throw AppError.forbidden('Only public posts can be shared.');
  }

  const [inserted] = await deps.db
    .insert(posts)
    .values({
      authorId: actorId,
      content: normalizedContent,
      visibility,
      isShare: true,
      sharedPostId: resolvedOriginal.id,
    })
    .returning();

  if (!inserted) {
    throw new Error('Failed to create shared post.');
  }

  if (inserted.visibility === 'PUBLIC') {
    const authorUsername = await lookupAuthorUsername(deps.db, actorId);
    await invalidateAuthorProfileCache(deps, authorUsername);
  }

  await createNotificationSafely(
    {
      db: deps.db,
      redis: deps.redis ?? null,
      keyPrefix: deps.keyPrefix,
      logger: deps.logger,
    },
    {
      recipientId: resolvedOriginal.authorId,
      actorId,
      type: 'POST_SHARE',
      postId: resolvedOriginal.id,
    },
  );

  const [[hydrated], [shareAgg]] = await Promise.all([
    hydratePosts(deps.db, [inserted], actorId),
    deps.db
      .select({ value: count() })
      .from(posts)
      .where(eq(posts.sharedPostId, resolvedOriginal.id)),
  ]);

  if (!hydrated) {
    throw new Error('Failed to load shared post.');
  }

  return {
    post: hydrated,
    sharedOriginalPostId: resolvedOriginal.id,
    originalSharesCount: Number(shareAgg?.value ?? 1),
  };
}
