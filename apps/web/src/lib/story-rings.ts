import { and, type Database, eq, gt, inArray, or, stories, storyViews } from '@repo/db';
import type { StoryRingStatus } from '@repo/shared';

/**
 * Batched, zero-N+1 visibility-aware story ring status lookup for arbitrary user IDs.
 * - Unauthenticated viewers (`viewerId == null`) always receive `'none'` with zero SQL queries.
 * - Strictly excludes expired stories (`expires_at <= now`) and other users' `PRIVATE` stories
 *   (including stories authored by accepted friends).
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

  const normalizedViewer = viewerId?.trim().toLowerCase() || null;
  if (uniqueIds.length === 0 || !normalizedViewer) {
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
        or(eq(stories.authorId, normalizedViewer), eq(stories.visibility, 'PUBLIC'))!,
      ),
    );

  if (activeRows.length === 0) {
    return statusMap;
  }

  const activeStoryIds = activeRows.map((row) => row.id);
  const viewedRows = await db
    .select({ storyId: storyViews.storyId })
    .from(storyViews)
    .where(
      and(eq(storyViews.viewerId, normalizedViewer), inArray(storyViews.storyId, activeStoryIds)),
    );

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
