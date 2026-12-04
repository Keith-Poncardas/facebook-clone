import {
  and,
  asc,
  commentLikes,
  comments,
  count,
  type Database,
  eq,
  inArray,
  isNull,
  or,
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
import {
  type CommentAuthorDto,
  type CommentLikeMutationResult,
  type CommentNodeDto,
  type CreateCommentMutationResult,
  type DeleteCommentMutationResult,
  type EditCommentMutationResult,
  type PaginatedCommentsResponse,
  recomputeSubtreeLockState,
  type ToggleRepliesDisabledMutationResult,
} from './comment-types';
import { createNotificationSafely, type NotificationRedisClientLike } from './notifications';
import { canViewerSeePost } from './posts';
import { getStoryRingStatusMap } from './story-rings';

export type CommentsRedisClientLike = Partial<RateLimitRedisEvaluator> & NotificationRedisClientLike;

export interface CommentServiceDeps {
  db: Database;
  redis?: CommentsRedisClientLike | null;
  keyPrefix?: string;
  logger?: Logger;
  createRateLimitPolicy?: RateLimitPolicy;
  likeRateLimitPolicy?: RateLimitPolicy;
}

export interface ListPostCommentsOptions {
  cursor?: string;
  limit?: number;
  focusCommentId?: string | null;
}

export interface CreateCommentServiceInput {
  content: string;
  parentCommentId?: string | null;
}

export interface EditCommentServiceInput {
  content: string;
}

type RawCommentRow = typeof comments.$inferSelect;

interface PostSummaryRow {
  id: string;
  authorId: string;
  visibility: typeof posts.$inferSelect.visibility;
}

function normalizeId(id: string | null | undefined): string | null {
  return id ? id.trim().toLowerCase() : null;
}

function normalizeCommentContent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < LIMITS.COMMENT_CONTENT_MIN_LENGTH) {
    throw AppError.badRequest('Comment cannot be empty.');
  }
  if (trimmed.length > LIMITS.COMMENT_CONTENT_MAX_LENGTH) {
    throw AppError.badRequest(
      `Comment must be at most ${LIMITS.COMMENT_CONTENT_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function toCommentDepth(depth: number): 1 | 2 | 3 {
  if (depth <= 1) {
    return 1;
  }
  if (depth === 2) {
    return 2;
  }
  return 3;
}

async function enforceCommentRateLimit(
  deps: Pick<CommentServiceDeps, 'redis' | 'keyPrefix' | 'logger'>,
  policy: RateLimitPolicy,
  actorId: string,
): Promise<void> {
  if (!deps.redis || typeof deps.redis.eval !== 'function') {
    return;
  }

  const logger = deps.logger ?? createLogger('comments-service');
  const rl = await checkRateLimit(
    deps.redis as RateLimitRedisEvaluator,
    policy,
    actorId.trim().toLowerCase(),
    { keyPrefix: deps.keyPrefix, logger },
  );

  if (!rl.allowed) {
    throw AppError.rateLimited(rl.retryAfterSeconds, buildRateLimitHeaders(rl));
  }
}

async function loadPostSummary(
  db: Pick<Database, 'select'>,
  postId: string,
): Promise<PostSummaryRow | null> {
  const [post] = await db
    .select({
      id: posts.id,
      authorId: posts.authorId,
      visibility: posts.visibility,
    })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);

  return post ?? null;
}

async function loadAuthorizedPost(
  db: Pick<Database, 'select'>,
  postId: string,
  viewerId: string | null | undefined,
): Promise<PostSummaryRow> {
  const post = await loadPostSummary(db, postId);
  if (!post) {
    throw AppError.notFound('Post not found.');
  }

  const canSee = await canViewerSeePost(db, viewerId, post);
  if (!canSee) {
    throw AppError.notFound('Post not found.');
  }

  return post;
}

async function loadCommentWithPost(
  db: Pick<Database, 'select'>,
  commentId: string,
): Promise<{ comment: RawCommentRow; post: PostSummaryRow } | null> {
  const [row] = await db
    .select({
      comment: comments,
      postId: posts.id,
      postAuthorId: posts.authorId,
      postVisibility: posts.visibility,
    })
    .from(comments)
    .innerJoin(posts, eq(comments.postId, posts.id))
    .where(eq(comments.id, commentId))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    comment: row.comment,
    post: {
      id: row.postId,
      authorId: row.postAuthorId,
      visibility: row.postVisibility,
    },
  };
}

async function countActivePostComments(
  db: Pick<Database, 'select'>,
  postId: string,
): Promise<number> {
  const [agg] = await db
    .select({ value: count() })
    .from(comments)
    .where(and(eq(comments.postId, postId), isNull(comments.deletedAt)));
  return Number(agg?.value ?? 0);
}

function buildCommentNodeDto(params: {
  row: RawCommentRow;
  postAuthorId: string;
  viewerId: string | null;
  authorMap: ReadonlyMap<string, CommentAuthorDto>;
  likesCountMap: ReadonlyMap<string, number>;
  viewerLikedSet: ReadonlySet<string>;
  ancestorRepliesDisabled?: boolean;
  ancestorLockedForViewer?: boolean;
}): CommentNodeDto {
  const {
    row,
    postAuthorId,
    viewerId,
    authorMap,
    likesCountMap,
    viewerLikedSet,
    ancestorRepliesDisabled = false,
    ancestorLockedForViewer = false,
  } = params;

  const isDeleted = row.deletedAt !== null;
  const normalizedViewer = normalizeId(viewerId);
  const normalizedAuthor = normalizeId(row.authorId);
  const normalizedPostAuthor = normalizeId(postAuthorId);

  const author =
    !isDeleted && normalizedAuthor ? (authorMap.get(normalizedAuthor) ?? null) : null;

  const isCommentAuthor = Boolean(!isDeleted && normalizedViewer && normalizedAuthor === normalizedViewer);
  const isPostAuthor = Boolean(normalizedViewer && normalizedPostAuthor === normalizedViewer);

  const selfLockedForViewer =
    row.repliesDisabled && (!normalizedViewer || normalizedAuthor !== normalizedViewer);
  const effectiveRepliesDisabled = ancestorRepliesDisabled || row.repliesDisabled;
  const isReplyLockedForViewer = ancestorLockedForViewer || selfLockedForViewer;

  return {
    id: row.id,
    postId: row.postId,
    parentCommentId: row.parentCommentId,
    rootCommentId: row.rootCommentId,
    depth: toCommentDepth(row.depth),
    author,
    content: isDeleted ? null : row.content,
    isDeleted,
    repliesDisabled: row.repliesDisabled,
    effectiveRepliesDisabled,
    isReplyLockedForViewer,
    likesCount: isDeleted ? 0 : (likesCountMap.get(row.id.toLowerCase()) ?? 0),
    viewerHasLiked: isDeleted ? false : viewerLikedSet.has(row.id.toLowerCase()),
    canEdit: isCommentAuthor,
    canDelete: !isDeleted && (isCommentAuthor || isPostAuthor),
    canToggleRepliesDisabled: isCommentAuthor,
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    replies: [],
  };
}

/**
 * Hydrates a single comment row into a `CommentNodeDto` with accurate ancestor
 * `repliesDisabled` flags, author projection (`PUBLIC_USER_COLUMNS`), and like counts.
 */
async function hydrateSingleComment(
  db: Pick<Database, 'select'>,
  row: RawCommentRow,
  postAuthorId: string,
  viewerId: string | null,
): Promise<CommentNodeDto> {
  const normalizedViewer = normalizeId(viewerId);
  const ancestorIds = Array.from(
    new Set(
      [row.parentCommentId, row.rootCommentId].filter(
        (value): value is string => typeof value === 'string' && value.length > 0,
      ),
    ),
  );

  const [authorRows, likeCountRows, viewerLikeRows, ancestorRows, storyRingMap] = await Promise.all([
    row.authorId && row.deletedAt === null
      ? db.select(PUBLIC_USER_COLUMNS).from(users).where(eq(users.id, row.authorId)).limit(1)
      : Promise.resolve([]),
    row.deletedAt === null
      ? db
          .select({ value: count() })
          .from(commentLikes)
          .where(eq(commentLikes.commentId, row.id))
      : Promise.resolve([]),
    row.deletedAt === null && normalizedViewer
      ? db
          .select({ commentId: commentLikes.commentId })
          .from(commentLikes)
          .where(and(eq(commentLikes.commentId, row.id), eq(commentLikes.userId, normalizedViewer)))
          .limit(1)
      : Promise.resolve([]),
    ancestorIds.length > 0
      ? db
          .select({
            id: comments.id,
            authorId: comments.authorId,
            repliesDisabled: comments.repliesDisabled,
          })
          .from(comments)
          .where(inArray(comments.id, ancestorIds))
      : Promise.resolve([]),
    row.authorId && row.deletedAt === null
      ? getStoryRingStatusMap(db, normalizedViewer, [row.authorId])
      : Promise.resolve<Record<string, 'none' | 'unseen' | 'seen'>>({}),
  ]);

  const authorMap = new Map<string, CommentAuthorDto>();
  for (const authorRow of authorRows) {
    authorMap.set(authorRow.id.toLowerCase(), {
      id: authorRow.id,
      name: authorRow.name,
      username: authorRow.username,
      image: authorRow.image,
      storyRing: storyRingMap[authorRow.id] ?? 'none',
    });
  }

  const likesCountMap = new Map<string, number>();
  if (likeCountRows[0]) {
    likesCountMap.set(row.id.toLowerCase(), Number(likeCountRows[0].value ?? 0));
  }

  const viewerLikedSet = new Set<string>(viewerLikeRows.map((entry) => entry.commentId.toLowerCase()));

  let ancestorRepliesDisabled = false;
  let ancestorLockedForViewer = false;
  for (const ancestor of ancestorRows) {
    if (ancestor.repliesDisabled) {
      ancestorRepliesDisabled = true;
      if (!normalizedViewer || normalizeId(ancestor.authorId) !== normalizedViewer) {
        ancestorLockedForViewer = true;
      }
    }
  }

  return buildCommentNodeDto({
    row,
    postAuthorId,
    viewerId: normalizedViewer,
    authorMap,
    likesCountMap,
    viewerLikedSet,
    ancestorRepliesDisabled,
    ancestorLockedForViewer,
  });
}

/**
 * Lists cursor-paginated top-level comments (`depth = 1`) for an authorized post and
 * batch-hydrates all Level-2 and Level-3 replies in constant query count (zero N+1).
 */
export async function listPostComments(
  deps: Pick<CommentServiceDeps, 'db'>,
  rawPostId: string,
  viewerId: string | null | undefined,
  options: ListPostCommentsOptions = {},
): Promise<PaginatedCommentsResponse> {
  const parsedPostId = uuidSchema.safeParse(rawPostId);
  if (!parsedPostId.success) {
    throw AppError.badRequest('Invalid post ID.');
  }

  const post = await loadAuthorizedPost(deps.db, parsedPostId.data, viewerId);
  const normalizedViewer = normalizeId(viewerId);
  const limit = Math.min(
    Math.max(1, options.limit ?? LIMITS.DEFAULT_PAGE_SIZE),
    LIMITS.MAX_PAGE_SIZE,
  );
  const decodedCursor = options.cursor ? decodeTimestampCursor(options.cursor) : null;

  const conditions = [eq(comments.postId, post.id), eq(comments.depth, 1)];
  if (decodedCursor) {
    conditions.push(
      or(
        sql`${comments.createdAt} > ${decodedCursor.timestampIso}::timestamptz`,
        and(
          sql`${comments.createdAt} = ${decodedCursor.timestampIso}::timestamptz`,
          sql`${comments.id} > ${decodedCursor.id}::uuid`,
        ),
      )!,
    );
  }

  const [topLevelEntries, totalCommentsCount] = await Promise.all([
    deps.db
      .select({
        comment: comments,
        createdAtIso: sql<string>`to_char(${comments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(comments)
      .where(and(...conditions))
      .orderBy(asc(comments.createdAt), asc(comments.id))
      .limit(limit + 1),
    countActivePostComments(deps.db, post.id),
  ]);

  const hasMore = topLevelEntries.length > limit;
  const pageEntries = hasMore ? topLevelEntries.slice(0, limit) : topLevelEntries;
  let topLevelRows: RawCommentRow[] = pageEntries.map((entry) => entry.comment);

  // O(1) deep-link focus: ensure the targeted comment's root thread is included on page 1
  // even on posts with 20+ top-level comments (cursor remains anchored to natural page order).
  const parsedFocusId =
    !decodedCursor && options.focusCommentId
      ? uuidSchema.safeParse(options.focusCommentId)
      : null;

  if (parsedFocusId?.success) {
    const [focusTarget] = await deps.db
      .select({
        id: comments.id,
        rootCommentId: comments.rootCommentId,
      })
      .from(comments)
      .where(and(eq(comments.id, parsedFocusId.data), eq(comments.postId, post.id)))
      .limit(1);

    if (focusTarget) {
      const focusRootId = focusTarget.rootCommentId ?? focusTarget.id;
      const alreadyPresent = topLevelRows.some(
        (row) => row.id.toLowerCase() === focusRootId.toLowerCase(),
      );

      if (!alreadyPresent) {
        const [focusRootRow] = await deps.db
          .select()
          .from(comments)
          .where(
            and(
              eq(comments.id, focusRootId),
              eq(comments.postId, post.id),
              eq(comments.depth, 1),
            ),
          )
          .limit(1);

        if (focusRootRow) {
          topLevelRows = [focusRootRow, ...topLevelRows];
        }
      }
    }
  }

  if (topLevelRows.length === 0) {
    return {
      items: [],
      nextCursor: null,
      totalCommentsCount,
    };
  }

  const topLevelIds = topLevelRows.map((row) => row.id);

  // Single batched query for all Level-2 and Level-3 replies under the returned top-level comments.
  const replyRows = await deps.db
    .select()
    .from(comments)
    .where(inArray(comments.rootCommentId, topLevelIds))
    .orderBy(asc(comments.createdAt), asc(comments.id));

  const allRows: RawCommentRow[] = [...topLevelRows, ...replyRows];
  const allCommentIds = allRows.map((row) => row.id);
  const distinctAuthorIds = Array.from(
    new Set(
      allRows
        .filter((row) => row.deletedAt === null && typeof row.authorId === 'string')
        .map((row) => row.authorId as string),
    ),
  );

  // Batch-fetch public authors, like counts, viewer likes, and story rings in parallel (zero N+1).
  const [authorRows, likeCountRows, viewerLikeRows, storyRingMap] = await Promise.all([
    distinctAuthorIds.length > 0
      ? deps.db
          .select(PUBLIC_USER_COLUMNS)
          .from(users)
          .where(inArray(users.id, distinctAuthorIds))
      : Promise.resolve([]),
    deps.db
      .select({
        commentId: commentLikes.commentId,
        value: count(),
      })
      .from(commentLikes)
      .where(inArray(commentLikes.commentId, allCommentIds))
      .groupBy(commentLikes.commentId),
    normalizedViewer
      ? deps.db
          .select({ commentId: commentLikes.commentId })
          .from(commentLikes)
          .where(
            and(
              eq(commentLikes.userId, normalizedViewer),
              inArray(commentLikes.commentId, allCommentIds),
            ),
          )
      : Promise.resolve([]),
    getStoryRingStatusMap(deps.db, normalizedViewer, distinctAuthorIds),
  ]);

  const authorMap = new Map<string, CommentAuthorDto>();
  for (const authorRow of authorRows) {
    authorMap.set(authorRow.id.toLowerCase(), {
      id: authorRow.id,
      name: authorRow.name,
      username: authorRow.username,
      image: authorRow.image,
      storyRing: storyRingMap[authorRow.id] ?? 'none',
    });
  }

  const likesCountMap = new Map<string, number>();
  for (const likeRow of likeCountRows) {
    likesCountMap.set(likeRow.commentId.toLowerCase(), Number(likeRow.value ?? 0));
  }

  const viewerLikedSet = new Set<string>(
    viewerLikeRows.map((entry) => entry.commentId.toLowerCase()),
  );

  // Assemble the 3-level nested tree in memory.
  const nodeById = new Map<string, CommentNodeDto>();
  const topLevelNodes: CommentNodeDto[] = [];

  for (const row of topLevelRows) {
    const node = buildCommentNodeDto({
      row,
      postAuthorId: post.authorId,
      viewerId: normalizedViewer,
      authorMap,
      likesCountMap,
      viewerLikedSet,
    });
    nodeById.set(row.id.toLowerCase(), node);
    topLevelNodes.push(node);
  }

  // Attach Level-2 replies first, then Level-3 replies to guarantee parent presence.
  const depthTwoRows = replyRows.filter((row) => row.depth === 2);
  const depthThreeRows = replyRows.filter((row) => row.depth >= 3);

  for (const row of depthTwoRows) {
    const node = buildCommentNodeDto({
      row,
      postAuthorId: post.authorId,
      viewerId: normalizedViewer,
      authorMap,
      likesCountMap,
      viewerLikedSet,
    });
    nodeById.set(row.id.toLowerCase(), node);
    const parentNode = row.parentCommentId ? nodeById.get(row.parentCommentId.toLowerCase()) : undefined;
    if (parentNode) {
      parentNode.replies.push(node);
    }
  }

  for (const row of depthThreeRows) {
    const node = buildCommentNodeDto({
      row,
      postAuthorId: post.authorId,
      viewerId: normalizedViewer,
      authorMap,
      likesCountMap,
      viewerLikedSet,
    });
    nodeById.set(row.id.toLowerCase(), node);
    const parentNode = row.parentCommentId ? nodeById.get(row.parentCommentId.toLowerCase()) : undefined;
    if (parentNode) {
      parentNode.replies.push(node);
    }
  }

  const items = recomputeSubtreeLockState(topLevelNodes, normalizedViewer);
  const lastEntry = pageEntries[pageEntries.length - 1];
  const nextCursor =
    hasMore && lastEntry
      ? encodeTimestampCursor({
          timestamp: lastEntry.createdAtIso,
          id: lastEntry.comment.id,
        })
      : null;

  return {
    items,
    nextCursor,
    totalCommentsCount,
  };
}

/**
 * Creates a Level-1 comment or nested reply (depth 2..3) on an authorized post.
 * Enforces O(1) subtree `replies_disabled` locking across `[target, parent, root]`
 * and attaches replies triggered on a Level-3 comment at Level 3 under the same Level-2 parent.
 */
export async function createComment(
  deps: CommentServiceDeps,
  actorId: string,
  rawPostId: string,
  input: CreateCommentServiceInput,
): Promise<CreateCommentMutationResult> {
  const parsedPostId = uuidSchema.safeParse(rawPostId);
  if (!parsedPostId.success) {
    throw AppError.badRequest('Invalid post ID.');
  }

  const content = normalizeCommentContent(input.content);

  let parentTargetId: string | null = null;
  if (input.parentCommentId !== undefined && input.parentCommentId !== null) {
    const parsedParent = uuidSchema.safeParse(input.parentCommentId);
    if (!parsedParent.success) {
      throw AppError.badRequest('Invalid parent comment ID.');
    }
    parentTargetId = parsedParent.data;
  }

  const post = await loadAuthorizedPost(deps.db, parsedPostId.data, actorId);

  await enforceCommentRateLimit(
    deps,
    deps.createRateLimitPolicy ?? RATE_LIMIT_POLICIES.commentsCreate,
    actorId,
  );

  const normalizedActor = actorId.trim().toLowerCase();
  let effectiveParentId: string | null = null;
  let effectiveRootId: string | null = null;
  let effectiveDepth: 1 | 2 | 3 = 1;
  let repliedCommentAuthorId: string | null = null;

  if (parentTargetId) {
    // Scope target lookup strictly to `post.id` to prevent cross-post reply injection / probing.
    const [targetComment] = await deps.db
      .select()
      .from(comments)
      .where(and(eq(comments.id, parentTargetId), eq(comments.postId, post.id)))
      .limit(1);

    if (!targetComment) {
      throw AppError.notFound('Parent comment not found.');
    }

    if (targetComment.deletedAt !== null) {
      throw AppError.badRequest('Cannot reply to a deleted comment.');
    }

    repliedCommentAuthorId = targetComment.authorId;

    // O(1) subtree reply-lock verification inspecting at most 3 PK rows (target, parent, root).
    const ancestorIds = Array.from(
      new Set(
        [targetComment.id, targetComment.parentCommentId, targetComment.rootCommentId].filter(
          (value): value is string => typeof value === 'string' && value.length > 0,
        ),
      ),
    );

    const ancestorRows = await deps.db
      .select({
        id: comments.id,
        authorId: comments.authorId,
        repliesDisabled: comments.repliesDisabled,
      })
      .from(comments)
      .where(inArray(comments.id, ancestorIds));

    const blockedByLock = ancestorRows.some(
      (ancestor) =>
        ancestor.repliesDisabled && normalizeId(ancestor.authorId) !== normalizedActor,
    );

    if (blockedByLock) {
      throw AppError.forbidden('Replies are disabled for this comment thread.');
    }

    effectiveParentId =
      targetComment.depth >= LIMITS.COMMENT_MAX_DEPTH
        ? targetComment.parentCommentId
        : targetComment.id;
    effectiveRootId = targetComment.rootCommentId ?? targetComment.id;
    effectiveDepth = toCommentDepth(Math.min(targetComment.depth + 1, LIMITS.COMMENT_MAX_DEPTH));
  }

  const [created] = await deps.db
    .insert(comments)
    .values({
      postId: post.id,
      authorId: actorId,
      parentCommentId: effectiveParentId,
      rootCommentId: effectiveRootId,
      depth: effectiveDepth,
      content,
      repliesDisabled: false,
    })
    .returning();

  if (!created) {
    throw new Error('Failed to create comment.');
  }

  if (parentTargetId === null) {
    await createNotificationSafely(
      {
        db: deps.db,
        redis: deps.redis ?? null,
        keyPrefix: deps.keyPrefix,
        logger: deps.logger,
      },
      {
        recipientId: post.authorId,
        actorId,
        type: 'POST_COMMENT',
        postId: post.id,
        commentId: created.id,
      },
    );
  } else if (repliedCommentAuthorId) {
    await createNotificationSafely(
      {
        db: deps.db,
        redis: deps.redis ?? null,
        keyPrefix: deps.keyPrefix,
        logger: deps.logger,
      },
      {
        recipientId: repliedCommentAuthorId,
        actorId,
        type: 'COMMENT_REPLY',
        postId: post.id,
        commentId: created.id,
      },
    );
  }

  const [comment, postCommentsCount] = await Promise.all([
    hydrateSingleComment(deps.db, created, post.authorId, actorId),
    countActivePostComments(deps.db, post.id),
  ]);

  return {
    comment,
    postCommentsCount,
  };
}

/**
 * Edits an active comment's text. Strictly limited to the comment author (`403` for all others,
 * including the post author). Sets `editedAt`.
 */
export async function editComment(
  deps: Pick<CommentServiceDeps, 'db'>,
  actorId: string,
  rawCommentId: string,
  input: EditCommentServiceInput,
): Promise<EditCommentMutationResult> {
  const parsedCommentId = uuidSchema.safeParse(rawCommentId);
  if (!parsedCommentId.success) {
    throw AppError.badRequest('Invalid comment ID.');
  }

  const content = normalizeCommentContent(input.content);
  const loaded = await loadCommentWithPost(deps.db, parsedCommentId.data);
  if (!loaded) {
    throw AppError.notFound('Comment not found.');
  }

  const canSee = await canViewerSeePost(deps.db, actorId, loaded.post);
  if (!canSee) {
    throw AppError.notFound('Comment not found.');
  }

  if (loaded.comment.deletedAt !== null) {
    throw AppError.badRequest('Cannot edit a deleted comment.');
  }

  if (normalizeId(loaded.comment.authorId) !== normalizeId(actorId)) {
    throw AppError.forbidden('You can only edit your own comments.');
  }

  const now = new Date();
  const [updated] = await deps.db
    .update(comments)
    .set({
      content,
      editedAt: now,
      updatedAt: now,
    })
    .where(eq(comments.id, loaded.comment.id))
    .returning();

  if (!updated) {
    throw AppError.notFound('Comment not found.');
  }

  const comment = await hydrateSingleComment(deps.db, updated, loaded.post.authorId, actorId);
  return { comment };
}

/**
 * Toggles `repliesDisabled` on an active comment. Strictly limited to the comment author
 * (`403` for all others, including the post author). Does not alter `editedAt`.
 */
export async function setCommentRepliesDisabled(
  deps: Pick<CommentServiceDeps, 'db'>,
  actorId: string,
  rawCommentId: string,
  repliesDisabled: boolean,
): Promise<ToggleRepliesDisabledMutationResult> {
  const parsedCommentId = uuidSchema.safeParse(rawCommentId);
  if (!parsedCommentId.success) {
    throw AppError.badRequest('Invalid comment ID.');
  }

  const loaded = await loadCommentWithPost(deps.db, parsedCommentId.data);
  if (!loaded) {
    throw AppError.notFound('Comment not found.');
  }

  const canSee = await canViewerSeePost(deps.db, actorId, loaded.post);
  if (!canSee) {
    throw AppError.notFound('Comment not found.');
  }

  if (loaded.comment.deletedAt !== null) {
    throw AppError.badRequest('Cannot modify reply settings on a deleted comment.');
  }

  if (normalizeId(loaded.comment.authorId) !== normalizeId(actorId)) {
    throw AppError.forbidden('Only the comment author can change reply settings.');
  }

  const [updated] = await deps.db
    .update(comments)
    .set({
      repliesDisabled,
      updatedAt: new Date(),
    })
    .where(eq(comments.id, loaded.comment.id))
    .returning();

  if (!updated) {
    throw AppError.notFound('Comment not found.');
  }

  const comment = await hydrateSingleComment(deps.db, updated, loaded.post.authorId, actorId);
  return { comment };
}

/**
 * Deletes an active comment. Authorized for both the comment author and the post author.
 * - Leaf comment (0 children): hard-deletes and prunes any now-childless soft-deleted ancestors.
 * - Parent comment (>= 1 child): soft-deletes (`author_id = NULL`, `content = NULL`,
 *   `deleted_at = now()`) and removes `comment_likes`, preserving nested child replies.
 */
export async function deleteComment(
  deps: Pick<CommentServiceDeps, 'db'>,
  actorId: string,
  rawCommentId: string,
): Promise<DeleteCommentMutationResult> {
  const parsedCommentId = uuidSchema.safeParse(rawCommentId);
  if (!parsedCommentId.success) {
    throw AppError.badRequest('Invalid comment ID.');
  }

  const loaded = await loadCommentWithPost(deps.db, parsedCommentId.data);
  if (!loaded) {
    throw AppError.notFound('Comment not found.');
  }

  const normalizedActor = normalizeId(actorId);
  const isCommentAuthor =
    loaded.comment.authorId !== null && normalizeId(loaded.comment.authorId) === normalizedActor;
  const isPostAuthor = normalizeId(loaded.post.authorId) === normalizedActor;

  if (!isCommentAuthor && !isPostAuthor) {
    const canSee = await canViewerSeePost(deps.db, actorId, loaded.post);
    if (!canSee) {
      throw AppError.notFound('Comment not found.');
    }
    throw AppError.forbidden('You do not have permission to delete this comment.');
  }

  if (loaded.comment.deletedAt !== null) {
    throw AppError.badRequest('Comment has already been deleted.');
  }

  const outcome = await deps.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(comments)
      .where(eq(comments.id, loaded.comment.id))
      .for('update');

    if (!locked) {
      throw AppError.notFound('Comment not found.');
    }

    if (locked.deletedAt !== null) {
      throw AppError.badRequest('Comment has already been deleted.');
    }

    const [childRow] = await tx
      .select({ id: comments.id })
      .from(comments)
      .where(eq(comments.parentCommentId, locked.id))
      .limit(1);

    if (childRow) {
      const now = new Date();
      const [softDeleted] = await tx
        .update(comments)
        .set({
          authorId: null,
          content: null,
          deletedAt: now,
          updatedAt: now,
        })
        .where(eq(comments.id, locked.id))
        .returning();

      await tx.delete(commentLikes).where(eq(commentLikes.commentId, locked.id));

      if (!softDeleted) {
        throw AppError.notFound('Comment not found.');
      }

      const postCommentsCount = await countActivePostComments(tx, loaded.post.id);
      return {
        mode: 'SOFT_DELETED' as const,
        softDeletedRow: softDeleted,
        postCommentsCount,
      };
    }

    // Leaf comment: hard-delete and prune any now-childless soft-deleted ancestors bottom-up (L2 -> L1).
    await tx.delete(comments).where(eq(comments.id, locked.id));

    const prunedAncestorIds: string[] = [];
    let candidateParentId = locked.parentCommentId;
    let hops = 0;

    while (candidateParentId && hops < 2) {
      hops += 1;
      const [parentRow] = await tx
        .select()
        .from(comments)
        .where(eq(comments.id, candidateParentId))
        .for('update');

      if (!parentRow || parentRow.deletedAt === null) {
        break;
      }

      const [remainingChild] = await tx
        .select({ id: comments.id })
        .from(comments)
        .where(eq(comments.parentCommentId, parentRow.id))
        .limit(1);

      if (remainingChild) {
        break;
      }

      await tx.delete(comments).where(eq(comments.id, parentRow.id));
      prunedAncestorIds.push(parentRow.id);
      candidateParentId = parentRow.parentCommentId;
    }

    const postCommentsCount = await countActivePostComments(tx, loaded.post.id);
    return {
      mode: 'HARD_DELETED' as const,
      commentId: locked.id,
      prunedAncestorIds,
      postCommentsCount,
    };
  });

  if (outcome.mode === 'SOFT_DELETED') {
    const comment = await hydrateSingleComment(
      deps.db,
      outcome.softDeletedRow,
      loaded.post.authorId,
      actorId,
    );
    return {
      mode: 'SOFT_DELETED',
      commentId: comment.id,
      comment,
      postCommentsCount: outcome.postCommentsCount,
    };
  }

  return {
    mode: 'HARD_DELETED',
    commentId: outcome.commentId,
    prunedAncestorIds: outcome.prunedAncestorIds,
    postCommentsCount: outcome.postCommentsCount,
  };
}

/**
 * Idempotently likes an active comment on a post the viewer is authorized to see.
 */
export async function likeComment(
  deps: CommentServiceDeps,
  actorId: string,
  rawCommentId: string,
): Promise<CommentLikeMutationResult> {
  const parsedCommentId = uuidSchema.safeParse(rawCommentId);
  if (!parsedCommentId.success) {
    throw AppError.badRequest('Invalid comment ID.');
  }

  await enforceCommentRateLimit(
    deps,
    deps.likeRateLimitPolicy ?? RATE_LIMIT_POLICIES.commentLikesToggle,
    actorId,
  );

  const loaded = await loadCommentWithPost(deps.db, parsedCommentId.data);
  if (!loaded) {
    throw AppError.notFound('Comment not found.');
  }

  const canSee = await canViewerSeePost(deps.db, actorId, loaded.post);
  if (!canSee) {
    throw AppError.notFound('Comment not found.');
  }

  if (loaded.comment.deletedAt !== null) {
    throw AppError.badRequest('Cannot like a deleted comment.');
  }

  const [insertedLike] = await deps.db
    .insert(commentLikes)
    .values({
      commentId: loaded.comment.id,
      userId: actorId,
    })
    .onConflictDoNothing({
      target: [commentLikes.commentId, commentLikes.userId],
    })
    .returning({ commentId: commentLikes.commentId });

  if (insertedLike && loaded.comment.authorId) {
    await createNotificationSafely(
      {
        db: deps.db,
        redis: deps.redis ?? null,
        keyPrefix: deps.keyPrefix,
        logger: deps.logger,
      },
      {
        recipientId: loaded.comment.authorId,
        actorId,
        type: 'COMMENT_LIKE',
        postId: loaded.post.id,
        commentId: loaded.comment.id,
      },
    );
  }

  const [agg] = await deps.db
    .select({ value: count() })
    .from(commentLikes)
    .where(eq(commentLikes.commentId, loaded.comment.id));

  return {
    commentId: loaded.comment.id,
    liked: true,
    likesCount: Number(agg?.value ?? 0),
  };
}

/**
 * Idempotently unlikes an active comment on a post the viewer is authorized to see.
 */
export async function unlikeComment(
  deps: CommentServiceDeps,
  actorId: string,
  rawCommentId: string,
): Promise<CommentLikeMutationResult> {
  const parsedCommentId = uuidSchema.safeParse(rawCommentId);
  if (!parsedCommentId.success) {
    throw AppError.badRequest('Invalid comment ID.');
  }

  await enforceCommentRateLimit(
    deps,
    deps.likeRateLimitPolicy ?? RATE_LIMIT_POLICIES.commentLikesToggle,
    actorId,
  );

  const loaded = await loadCommentWithPost(deps.db, parsedCommentId.data);
  if (!loaded) {
    throw AppError.notFound('Comment not found.');
  }

  const canSee = await canViewerSeePost(deps.db, actorId, loaded.post);
  if (!canSee) {
    throw AppError.notFound('Comment not found.');
  }

  if (loaded.comment.deletedAt !== null) {
    throw AppError.badRequest('Cannot unlike a deleted comment.');
  }

  await deps.db
    .delete(commentLikes)
    .where(and(eq(commentLikes.commentId, loaded.comment.id), eq(commentLikes.userId, actorId)));

  const [agg] = await deps.db
    .select({ value: count() })
    .from(commentLikes)
    .where(eq(commentLikes.commentId, loaded.comment.id));

  return {
    commentId: loaded.comment.id,
    liked: false,
    likesCount: Number(agg?.value ?? 0),
  };
}
