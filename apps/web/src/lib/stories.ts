import {
  and,
  asc,
  count,
  type Database,
  desc,
  eq,
  follows,
  gt,
  inArray,
  mediaAssets,
  ne,
  or,
  PUBLIC_USER_COLUMNS,
  stories,
  storyReactions,
  storyViews,
  users,
} from '@repo/db';
import {
  AppError,
  type CreateStoryInput,
  createStorySchema,
  LIMITS,
  type StoryBackground,
  type StoryType,
  type StoryVisibility,
  uuidSchema,
} from '@repo/shared';
import { createLogger, type Logger } from '@repo/shared/server';
import { deleteCloudinaryAsset } from './cloudinary';
import { verifyOwnedStoryAsset } from './media-assets';
import { getAcceptedFriendIds } from './social-relationships';
import {
  type CreateStoryResponseDto,
  type DeleteStoryResponseDto,
  type RecordStoryViewResponseDto,
  type StoryAuthorDto,
  type StoryDetailResponseDto,
  type StoryFeedResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
  type StoryRingStatus,
  type StoryViewerDto,
  type StoryViewsListResponseDto,
  type UserStoriesResponseDto,
} from './story-types';

export interface StoryServiceDeps {
  db: Database;
  now?: () => Date;
  logger?: Logger;
  deleteAsset?: (publicId: string) => Promise<{ ok: boolean; reason?: string }>;
}

interface RawStoryRow {
  id: string;
  authorId: string;
  type: StoryType;
  visibility: StoryVisibility;
  mediaAssetId: string | null;
  textContent: string | null;
  backgroundStyle: StoryBackground | null;
  expiresAt: Date;
  createdAt: Date;
}

const defaultLogger = createLogger('stories');
const STORY_TTL_MS = LIMITS.STORY_TTL_HOURS * 60 * 60 * 1000;

function parseStoryId(rawStoryId: string): string {
  const parsed = uuidSchema.safeParse(rawStoryId);
  if (!parsed.success) {
    throw AppError.badRequest('Invalid story ID.');
  }
  return parsed.data;
}

/**
 * Enforces strict story visibility BEFORE checking expiration so unauthorized
 * callers (including accepted friends) can never probe whether a PRIVATE story
 * exists or expired.
 */
function assertCanViewStory(
  story: Pick<RawStoryRow, 'authorId' | 'visibility' | 'expiresAt'>,
  viewerId: string,
  now: Date,
): void {
  if (story.visibility === 'PRIVATE' && story.authorId !== viewerId) {
    throw AppError.forbidden('You do not have permission to view this story.');
  }

  if (story.expiresAt.getTime() <= now.getTime()) {
    throw AppError.gone('This story has expired.');
  }
}

async function hydrateStoryRows(
  db: Pick<Database, 'select'>,
  viewerId: string,
  rawRows: readonly RawStoryRow[],
): Promise<{
  itemsById: Map<string, StoryItemDto>;
  authorsById: Map<string, StoryAuthorDto>;
}> {
  const itemsById = new Map<string, StoryItemDto>();
  const authorsById = new Map<string, StoryAuthorDto>();

  if (rawRows.length === 0) {
    return { itemsById, authorsById };
  }

  const storyIds = rawRows.map((row) => row.id);
  const authorIds = Array.from(new Set(rawRows.map((row) => row.authorId)));
  const mediaAssetIds = Array.from(
    new Set(
      rawRows
        .map((row) => row.mediaAssetId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  );
  const ownStoryIds = rawRows
    .filter((row) => row.authorId === viewerId)
    .map((row) => row.id);

  const [
    authorRows,
    assetRows,
    heartAggRows,
    viewerHeartRows,
    viewerViewRows,
    ownViewAggRows,
  ] = await Promise.all([
    db
      .select(PUBLIC_USER_COLUMNS)
      .from(users)
      .where(inArray(users.id, authorIds)),

    mediaAssetIds.length > 0
      ? db
          .select({
            id: mediaAssets.id,
            secureUrl: mediaAssets.secureUrl,
            width: mediaAssets.width,
            height: mediaAssets.height,
          })
          .from(mediaAssets)
          .where(inArray(mediaAssets.id, mediaAssetIds))
      : Promise.resolve([]),

    db
      .select({
        storyId: storyReactions.storyId,
        value: count(),
      })
      .from(storyReactions)
      .where(inArray(storyReactions.storyId, storyIds))
      .groupBy(storyReactions.storyId),

    db
      .select({ storyId: storyReactions.storyId })
      .from(storyReactions)
      .where(
        and(
          inArray(storyReactions.storyId, storyIds),
          eq(storyReactions.userId, viewerId),
        ),
      ),

    db
      .select({ storyId: storyViews.storyId })
      .from(storyViews)
      .where(
        and(
          inArray(storyViews.storyId, storyIds),
          eq(storyViews.viewerId, viewerId),
        ),
      ),

    ownStoryIds.length > 0
      ? db
          .select({
            storyId: storyViews.storyId,
            value: count(),
          })
          .from(storyViews)
          .where(
            and(
              inArray(storyViews.storyId, ownStoryIds),
              ne(storyViews.viewerId, viewerId),
            ),
          )
          .groupBy(storyViews.storyId)
      : Promise.resolve([]),
  ]);

  for (const author of authorRows) {
    authorsById.set(author.id, {
      id: author.id,
      name: author.name,
      username: author.username,
      image: author.image,
    });
  }

  const assetById = new Map(assetRows.map((asset) => [asset.id, asset]));
  const heartCountByStory = new Map(heartAggRows.map((r) => [r.storyId, Number(r.value ?? 0)]));
  const viewerHeartedSet = new Set(viewerHeartRows.map((r) => r.storyId));
  const viewerViewedSet = new Set(viewerViewRows.map((r) => r.storyId));
  const ownViewCountByStory = new Map(
    ownViewAggRows.map((r) => [r.storyId, Number(r.value ?? 0)]),
  );

  for (const row of rawRows) {
    const asset = row.mediaAssetId ? assetById.get(row.mediaAssetId) : undefined;
    const isOwn = row.authorId === viewerId;

    itemsById.set(row.id, {
      id: row.id,
      authorId: row.authorId,
      type: row.type,
      visibility: row.visibility,
      imageUrl: asset?.secureUrl ?? null,
      imageWidth: asset?.width ?? null,
      imageHeight: asset?.height ?? null,
      textContent: row.textContent,
      backgroundStyle: row.backgroundStyle,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      hasViewed: viewerViewedSet.has(row.id),
      heartCount: heartCountByStory.get(row.id) ?? 0,
      viewerHasHearted: viewerHeartedSet.has(row.id),
      viewCount: isOwn ? (ownViewCountByStory.get(row.id) ?? 0) : null,
    });
  }

  return { itemsById, authorsById };
}

function buildStoryGroup(
  author: StoryAuthorDto,
  storyItems: StoryItemDto[],
  viewerId: string,
): StoryGroupDto {
  const latestStory = storyItems[storyItems.length - 1]!;
  return {
    author,
    isOwn: author.id === viewerId,
    hasUnseen: storyItems.some((item) => !item.hasViewed),
    latestStoryCreatedAt: latestStory.createdAt,
    stories: storyItems,
  };
}

/**
 * Creates a 24-hour IMAGE or TEXT story while strictly enforcing the max-3-active-story
 * limit under concurrency via `SELECT ... FROM users WHERE id = :authorId FOR UPDATE`.
 */
export async function createStory(
  deps: StoryServiceDeps,
  authorId: string,
  rawInput: CreateStoryInput,
): Promise<CreateStoryResponseDto> {
  const parsed = createStorySchema.safeParse(rawInput);
  if (!parsed.success) {
    throw AppError.validation(
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
        message: issue.message,
      })),
      'Invalid story payload.',
    );
  }

  const input = parsed.data;
  const now = (deps.now ?? (() => new Date()))();
  const expiresAt = new Date(now.getTime() + STORY_TTL_MS);

  const { insertedRow, activeCount, attachedAsset } = await deps.db.transaction(async (tx) => {
    // Serialize concurrent story creation per user so active count can never exceed 3.
    const [lockedUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, authorId))
      .for('update');

    if (!lockedUser) {
      throw AppError.notFound('User account not found.');
    }

    const [activeAgg] = await tx
      .select({ value: count() })
      .from(stories)
      .where(and(eq(stories.authorId, authorId), gt(stories.expiresAt, now)));

    const currentActive = Number(activeAgg?.value ?? 0);
    if (currentActive >= LIMITS.STORY_MAX_ACTIVE) {
      throw AppError.conflict(
        `You can have at most ${LIMITS.STORY_MAX_ACTIVE} active stories at a time. Wait for one to expire or delete an existing story.`,
      );
    }

    if (input.type === 'IMAGE') {
      const asset = await verifyOwnedStoryAsset(tx, {
        assetId: input.mediaAssetId,
        ownerId: authorId,
      });

      const [inserted] = await tx
        .insert(stories)
        .values({
          authorId,
          type: 'IMAGE',
          visibility: input.visibility,
          mediaAssetId: asset.id,
          textContent: null,
          backgroundStyle: null,
          expiresAt,
          createdAt: now,
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to create image story.');
      }

      await tx
        .update(mediaAssets)
        .set({ attachedStoryId: inserted.id })
        .where(and(eq(mediaAssets.id, asset.id), eq(mediaAssets.ownerId, authorId)));

      return {
        insertedRow: inserted,
        activeCount: currentActive + 1,
        attachedAsset: asset,
      };
    }

    const [inserted] = await tx
      .insert(stories)
      .values({
        authorId,
        type: 'TEXT',
        visibility: input.visibility,
        mediaAssetId: null,
        textContent: input.textContent,
        backgroundStyle: input.backgroundStyle,
        expiresAt,
        createdAt: now,
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to create text story.');
    }

    return {
      insertedRow: inserted,
      activeCount: currentActive + 1,
      attachedAsset: null,
    };
  });

  const story: StoryItemDto = {
    id: insertedRow.id,
    authorId: insertedRow.authorId,
    type: insertedRow.type,
    visibility: insertedRow.visibility,
    imageUrl: attachedAsset?.secureUrl ?? null,
    imageWidth: attachedAsset?.width ?? null,
    imageHeight: attachedAsset?.height ?? null,
    textContent: insertedRow.textContent,
    backgroundStyle: insertedRow.backgroundStyle,
    createdAt: insertedRow.createdAt.toISOString(),
    expiresAt: insertedRow.expiresAt.toISOString(),
    hasViewed: false,
    heartCount: 0,
    viewerHasHearted: false,
    viewCount: 0,
  };

  return { story, activeCount };
}

/**
 * Returns the grouped active story tray for `viewerId` aligned with Newsfeed social graph:
 * - Own active stories (PUBLIC + PRIVATE) as `ownGroup`
 * - Accepted friends & followed users' active PUBLIC stories as `groups`
 * Ordered: unseen groups newest-first, then seen groups newest-first. Zero N+1 queries.
 */
export async function listStoryFeed(
  deps: StoryServiceDeps,
  viewerId: string,
): Promise<StoryFeedResponseDto> {
  const now = (deps.now ?? (() => new Date()))();

  const [friendIds, followedRows] = await Promise.all([
    getAcceptedFriendIds(deps.db, viewerId),
    deps.db
      .select({ followingId: follows.followingId })
      .from(follows)
      .where(eq(follows.followerId, viewerId)),
  ]);

  const otherAuthorIds = Array.from(
    new Set([...friendIds, ...followedRows.map((row) => row.followingId)]),
  ).filter((id) => id !== viewerId);

  const visibilityCondition =
    otherAuthorIds.length > 0
      ? or(
          eq(stories.authorId, viewerId),
          and(inArray(stories.authorId, otherAuthorIds), eq(stories.visibility, 'PUBLIC')),
        )!
      : eq(stories.authorId, viewerId);

  const rawRows = await deps.db
    .select()
    .from(stories)
    .where(and(gt(stories.expiresAt, now), visibilityCondition))
    .orderBy(asc(stories.createdAt), asc(stories.id));

  if (rawRows.length === 0) {
    return {
      ownGroup: null,
      groups: [],
      ownActiveCount: 0,
      maxActiveStories: LIMITS.STORY_MAX_ACTIVE,
    };
  }

  const { itemsById, authorsById } = await hydrateStoryRows(deps.db, viewerId, rawRows);

  const groupedByAuthor = new Map<string, StoryItemDto[]>();
  for (const row of rawRows) {
    const item = itemsById.get(row.id);
    if (!item) {
      continue;
    }
    const list = groupedByAuthor.get(row.authorId) ?? [];
    list.push(item);
    groupedByAuthor.set(row.authorId, list);
  }

  let ownGroup: StoryGroupDto | null = null;
  const otherGroups: StoryGroupDto[] = [];

  for (const [authorId, storyItems] of groupedByAuthor.entries()) {
    const author = authorsById.get(authorId);
    if (!author || storyItems.length === 0) {
      continue;
    }
    const group = buildStoryGroup(author, storyItems, viewerId);
    if (authorId === viewerId) {
      ownGroup = group;
    } else {
      otherGroups.push(group);
    }
  }

  otherGroups.sort((a, b) => {
    if (a.hasUnseen !== b.hasUnseen) {
      return a.hasUnseen ? -1 : 1;
    }
    const timeDiff = Date.parse(b.latestStoryCreatedAt) - Date.parse(a.latestStoryCreatedAt);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return b.author.id.localeCompare(a.author.id);
  });

  return {
    ownGroup,
    groups: otherGroups,
    ownActiveCount: ownGroup?.stories.length ?? 0,
    maxActiveStories: LIMITS.STORY_MAX_ACTIVE,
  };
}

/**
 * Fetches all active accessible stories for a specific user by `username`.
 * Non-authors strictly see `PUBLIC` active stories only (`PRIVATE` stories are excluded
 * even when viewer and target are accepted friends).
 */
export async function getUserActiveStories(
  deps: StoryServiceDeps,
  viewerId: string,
  rawUsername: string,
): Promise<UserStoriesResponseDto> {
  const normalizedUsername = rawUsername.trim().toLowerCase();
  if (!normalizedUsername) {
    throw AppError.badRequest('Invalid username.');
  }

  const [targetUser] = await deps.db
    .select(PUBLIC_USER_COLUMNS)
    .from(users)
    .where(eq(users.username, normalizedUsername))
    .limit(1);

  if (!targetUser) {
    throw AppError.notFound('User not found.');
  }

  const now = (deps.now ?? (() => new Date()))();
  const isOwn = targetUser.id === viewerId;

  const conditions = [eq(stories.authorId, targetUser.id), gt(stories.expiresAt, now)];
  if (!isOwn) {
    conditions.push(eq(stories.visibility, 'PUBLIC'));
  }

  const rawRows = await deps.db
    .select()
    .from(stories)
    .where(and(...conditions))
    .orderBy(asc(stories.createdAt), asc(stories.id));

  if (rawRows.length === 0) {
    return { group: null };
  }

  const { itemsById, authorsById } = await hydrateStoryRows(deps.db, viewerId, rawRows);
  const author = authorsById.get(targetUser.id) ?? {
    id: targetUser.id,
    name: targetUser.name,
    username: targetUser.username,
    image: targetUser.image,
  };

  const storyItems = rawRows
    .map((row) => itemsById.get(row.id))
    .filter((item): item is StoryItemDto => Boolean(item));

  return {
    group: storyItems.length > 0 ? buildStoryGroup(author, storyItems, viewerId) : null,
  };
}

/**
 * Retrieves a single active story and its author's active slideshow group.
 * Enforces `403 Forbidden` on non-author PRIVATE stories before `410 Gone` expiry checks.
 */
export async function getStoryById(
  deps: StoryServiceDeps,
  viewerId: string,
  rawStoryId: string,
): Promise<StoryDetailResponseDto> {
  const storyId = parseStoryId(rawStoryId);
  const now = (deps.now ?? (() => new Date()))();

  const [target] = await deps.db
    .select()
    .from(stories)
    .where(eq(stories.id, storyId))
    .limit(1);

  if (!target) {
    throw AppError.notFound('Story not found.');
  }

  assertCanViewStory(target, viewerId, now);

  const isOwn = target.authorId === viewerId;
  const siblingConditions = [eq(stories.authorId, target.authorId), gt(stories.expiresAt, now)];
  if (!isOwn) {
    siblingConditions.push(eq(stories.visibility, 'PUBLIC'));
  }

  const siblingRows = await deps.db
    .select()
    .from(stories)
    .where(and(...siblingConditions))
    .orderBy(asc(stories.createdAt), asc(stories.id));

  const rowsToHydrate = siblingRows.some((r) => r.id === target.id)
    ? siblingRows
    : [...siblingRows, target];

  const { itemsById, authorsById } = await hydrateStoryRows(deps.db, viewerId, rowsToHydrate);
  const story = itemsById.get(target.id);
  const author = authorsById.get(target.authorId);

  if (!story || !author) {
    throw AppError.notFound('Story not found.');
  }

  const groupStories = rowsToHydrate
    .map((row) => itemsById.get(row.id))
    .filter((item): item is StoryItemDto => Boolean(item));

  return {
    story,
    group: buildStoryGroup(author, groupStories, viewerId),
  };
}

/**
 * Author-only early deletion of a story. Frees one active story slot immediately,
 * removes the linked `media_assets` row (detaching any chat reply snapshots via
 * `messages.story_id = NULL`), and runs best-effort Cloudinary cleanup post-commit.
 */
export async function deleteStory(
  deps: StoryServiceDeps,
  viewerId: string,
  rawStoryId: string,
): Promise<DeleteStoryResponseDto> {
  const storyId = parseStoryId(rawStoryId);
  const now = (deps.now ?? (() => new Date()))();
  const logger = deps.logger ?? defaultLogger;
  const deleteAsset = deps.deleteAsset ?? ((publicId) => deleteCloudinaryAsset(publicId));

  const { publicIdToDelete, activeCount } = await deps.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: stories.id,
        authorId: stories.authorId,
        mediaAssetId: stories.mediaAssetId,
      })
      .from(stories)
      .where(eq(stories.id, storyId))
      .limit(1);

    if (!existing) {
      throw AppError.notFound('Story not found.');
    }

    if (existing.authorId !== viewerId) {
      throw AppError.forbidden('You do not have permission to delete this story.');
    }

    // Lock author row so returned activeCount is strictly consistent under concurrency.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, viewerId)).for('update');

    let cloudinaryPublicId: string | null = null;
    if (existing.mediaAssetId) {
      const [asset] = await tx
        .select({ cloudinaryPublicId: mediaAssets.cloudinaryPublicId })
        .from(mediaAssets)
        .where(eq(mediaAssets.id, existing.mediaAssetId))
        .limit(1);
      cloudinaryPublicId = asset?.cloudinaryPublicId ?? null;
    }

    await tx
      .delete(stories)
      .where(and(eq(stories.id, existing.id), eq(stories.authorId, viewerId)));

    if (existing.mediaAssetId) {
      await tx
        .delete(mediaAssets)
        .where(and(eq(mediaAssets.id, existing.mediaAssetId), eq(mediaAssets.ownerId, viewerId)));
    }

    const [activeAgg] = await tx
      .select({ value: count() })
      .from(stories)
      .where(and(eq(stories.authorId, viewerId), gt(stories.expiresAt, now)));

    return {
      publicIdToDelete: cloudinaryPublicId,
      activeCount: Number(activeAgg?.value ?? 0),
    };
  });

  if (publicIdToDelete) {
    try {
      const result = await deleteAsset(publicIdToDelete);
      if (!result.ok) {
        logger.warn('Best-effort Cloudinary deletion failed after story delete', {
          storyId,
          publicId: publicIdToDelete,
          reason: result.reason,
        });
      }
    } catch (error) {
      logger.warn('Unexpected error during best-effort story Cloudinary cleanup', {
        storyId,
        publicId: publicIdToDelete,
        error,
      });
    }
  }

  return {
    deleted: true,
    id: storyId,
    activeCount,
  };
}

/**
 * Idempotently records that `viewerId` viewed an accessible active story.
 */
export async function recordStoryView(
  deps: StoryServiceDeps,
  viewerId: string,
  rawStoryId: string,
): Promise<RecordStoryViewResponseDto> {
  const storyId = parseStoryId(rawStoryId);
  const now = (deps.now ?? (() => new Date()))();

  const [target] = await deps.db
    .select({
      id: stories.id,
      authorId: stories.authorId,
      visibility: stories.visibility,
      expiresAt: stories.expiresAt,
    })
    .from(stories)
    .where(eq(stories.id, storyId))
    .limit(1);

  if (!target) {
    throw AppError.notFound('Story not found.');
  }

  assertCanViewStory(target, viewerId, now);

  await deps.db
    .insert(storyViews)
    .values({
      storyId: target.id,
      viewerId,
      viewedAt: now,
    })
    .onConflictDoNothing();

  return {
    storyId: target.id,
    viewed: true,
    viewedAt: now.toISOString(),
  };
}

/**
 * Author-only viewer list & count for a story (excludes self-views and exposes
 * strictly `PUBLIC_USER_COLUMNS`, never private emails).
 */
export async function listStoryViews(
  deps: StoryServiceDeps,
  viewerId: string,
  rawStoryId: string,
): Promise<StoryViewsListResponseDto> {
  const storyId = parseStoryId(rawStoryId);

  const [target] = await deps.db
    .select({
      id: stories.id,
      authorId: stories.authorId,
    })
    .from(stories)
    .where(eq(stories.id, storyId))
    .limit(1);

  if (!target) {
    throw AppError.notFound('Story not found.');
  }

  if (target.authorId !== viewerId) {
    throw AppError.forbidden('Only the story author can view the story viewers list.');
  }

  const rows = await deps.db
    .select({
      viewedAt: storyViews.viewedAt,
      id: users.id,
      name: users.name,
      username: users.username,
      image: users.image,
    })
    .from(storyViews)
    .innerJoin(users, eq(users.id, storyViews.viewerId))
    .where(and(eq(storyViews.storyId, target.id), ne(storyViews.viewerId, target.authorId)))
    .orderBy(desc(storyViews.viewedAt));

  const viewers: StoryViewerDto[] = rows.map((row) => ({
    user: {
      id: row.id,
      name: row.name,
      username: row.username,
      image: row.image,
    },
    viewedAt: row.viewedAt.toISOString(),
  }));

  return {
    storyId: target.id,
    totalViews: viewers.length,
    viewers,
  };
}

/**
 * Batched, zero-N+1 visibility-aware story ring status lookup for arbitrary user IDs.
 * - Unauthenticated viewers always receive `'none'` for every target user.
 * - Strictly excludes expired stories (`expires_at <= now`) and other users' `PRIVATE` stories.
 * - Returns `'unseen'` when >= 1 accessible active story has not been viewed by `viewerId`,
 *   `'seen'` when all accessible active stories have been viewed, and `'none'` otherwise.
 */
export async function getStoryRingStatusMap(
  db: Pick<Database, 'select'>,
  viewerId: string | null | undefined,
  targetUserIds: readonly string[],
  now: Date = new Date(),
): Promise<Record<string, StoryRingStatus>> {
  const uniqueIds = Array.from(new Set(targetUserIds.filter((id) => id.length > 0)));
  const statusMap: Record<string, StoryRingStatus> = {};

  for (const id of uniqueIds) {
    statusMap[id] = 'none';
  }

  if (uniqueIds.length === 0 || !viewerId) {
    return statusMap;
  }

  const activeRows = await db
    .select({
      id: stories.id,
      authorId: stories.authorId,
    })
    .from(stories)
    .where(
      and(
        inArray(stories.authorId, uniqueIds),
        gt(stories.expiresAt, now),
        or(eq(stories.authorId, viewerId), eq(stories.visibility, 'PUBLIC'))!,
      ),
    );

  if (activeRows.length === 0) {
    return statusMap;
  }

  const activeStoryIds = activeRows.map((row) => row.id);
  const viewedRows = await db
    .select({ storyId: storyViews.storyId })
    .from(storyViews)
    .where(and(eq(storyViews.viewerId, viewerId), inArray(storyViews.storyId, activeStoryIds)));

  const viewedSet = new Set(viewedRows.map((row) => row.storyId));

  const storyIdsByAuthor = new Map<string, string[]>();
  for (const row of activeRows) {
    const list = storyIdsByAuthor.get(row.authorId) ?? [];
    list.push(row.id);
    storyIdsByAuthor.set(row.authorId, list);
  }

  for (const [authorId, storyIds] of storyIdsByAuthor.entries()) {
    const hasUnseen = storyIds.some((id) => !viewedSet.has(id));
    statusMap[authorId] = hasUnseen ? 'unseen' : 'seen';
  }

  return statusMap;
}
