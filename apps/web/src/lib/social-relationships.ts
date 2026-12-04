import { and, type Database, eq, follows, friendships, inArray, or } from '@repo/db';
import {
  AppError,
  type SocialFriendshipState,
  type StoryRingStatus,
} from '@repo/shared';

export interface SocialUserSummary {
  id: string;
  name: string;
  username: string;
  image: string | null;
  bio: string | null;
  createdAt: string;
  storyRing?: StoryRingStatus;
}

export interface ViewerRelationship {
  targetUserId: string;
  friendshipStatus: SocialFriendshipState;
  isFollowing: boolean;
  isFollowedBy: boolean;
}

export interface SocialListItem {
  user: SocialUserSummary;
  connectedAt: string;
  relationship?: ViewerRelationship;
}

export interface PaginatedSocialList {
  items: SocialListItem[];
  nextCursor: string | null;
}

/**
 * Computes canonical `(user_low_id, user_high_id)` ordering matching
 * PostgreSQL's native `uuid` `<` operator and `friendships_canonical_pair_check`.
 * Throws `AppError.badRequest` when both IDs refer to the same user.
 */
export function canonicalUserPair(userA: string, userB: string): [string, string] {
  const normalizedA = userA.trim().toLowerCase();
  const normalizedB = userB.trim().toLowerCase();

  if (normalizedA === normalizedB) {
    throw AppError.badRequest('You cannot perform this social action on yourself.');
  }

  return normalizedA < normalizedB ? [normalizedA, normalizedB] : [normalizedB, normalizedA];
}

export function serializePublicUser(
  row: {
    id: string;
    name: string;
    username: string;
    image: string | null;
    bio: string | null;
    createdAt: Date;
  },
  storyRing?: StoryRingStatus,
): SocialUserSummary {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    image: row.image,
    bio: row.bio,
    createdAt: row.createdAt.toISOString(),
    ...(storyRing !== undefined ? { storyRing } : {}),
  };
}

/**
 * Returns the exact mutual friendship state + independent one-way follow flags
 * between `viewerId` and `targetUserId` using at most 2 indexed queries.
 */
export async function getViewerRelationship(
  db: Pick<Database, 'select'>,
  viewerId: string,
  targetUserId: string,
): Promise<ViewerRelationship> {
  const normalizedViewer = viewerId.trim().toLowerCase();
  const normalizedTarget = targetUserId.trim().toLowerCase();

  if (normalizedViewer === normalizedTarget) {
    return {
      targetUserId: normalizedTarget,
      friendshipStatus: 'SELF',
      isFollowing: false,
      isFollowedBy: false,
    };
  }

  const [lowId, highId] = canonicalUserPair(normalizedViewer, normalizedTarget);

  const [friendshipRows, followRows] = await Promise.all([
    db
      .select({
        status: friendships.status,
        requesterId: friendships.requesterId,
      })
      .from(friendships)
      .where(and(eq(friendships.userLowId, lowId), eq(friendships.userHighId, highId)))
      .limit(1),
    db
      .select({
        followerId: follows.followerId,
        followingId: follows.followingId,
      })
      .from(follows)
      .where(
        or(
          and(eq(follows.followerId, normalizedViewer), eq(follows.followingId, normalizedTarget)),
          and(eq(follows.followerId, normalizedTarget), eq(follows.followingId, normalizedViewer)),
        ),
      ),
  ]);

  let friendshipStatus: SocialFriendshipState = 'NONE';
  const row = friendshipRows[0];
  if (row) {
    if (row.status === 'ACCEPTED') {
      friendshipStatus = 'FRIENDS';
    } else {
      friendshipStatus =
        row.requesterId.toLowerCase() === normalizedViewer
          ? 'PENDING_OUTGOING'
          : 'PENDING_INCOMING';
    }
  }

  let isFollowing = false;
  let isFollowedBy = false;
  for (const f of followRows) {
    if (f.followerId.toLowerCase() === normalizedViewer) {
      isFollowing = true;
    }
    if (f.followerId.toLowerCase() === normalizedTarget) {
      isFollowedBy = true;
    }
  }

  return {
    targetUserId: normalizedTarget,
    friendshipStatus,
    isFollowing,
    isFollowedBy,
  };
}

/**
 * Batched relationship hydration for list pages (`/friends`, `/u/[username]` lists,
 * and future search/discover lists). Executes at most 2 indexed queries regardless
 * of the number of target IDs (zero N+1 queries).
 */
export async function getViewerRelationshipsMap(
  db: Pick<Database, 'select'>,
  viewerId: string,
  targetUserIds: readonly string[],
): Promise<Map<string, ViewerRelationship>> {
  const result = new Map<string, ViewerRelationship>();
  const normalizedViewer = viewerId.trim().toLowerCase();

  const distinctTargets = Array.from(
    new Set(targetUserIds.map((id) => id.trim().toLowerCase()).filter(Boolean)),
  );

  const otherIds: string[] = [];
  for (const id of distinctTargets) {
    if (id === normalizedViewer) {
      result.set(id, {
        targetUserId: id,
        friendshipStatus: 'SELF',
        isFollowing: false,
        isFollowedBy: false,
      });
    } else {
      otherIds.push(id);
      result.set(id, {
        targetUserId: id,
        friendshipStatus: 'NONE',
        isFollowing: false,
        isFollowedBy: false,
      });
    }
  }

  if (otherIds.length === 0) {
    return result;
  }

  const [friendshipRows, followRows] = await Promise.all([
    db
      .select({
        userLowId: friendships.userLowId,
        userHighId: friendships.userHighId,
        requesterId: friendships.requesterId,
        status: friendships.status,
      })
      .from(friendships)
      .where(
        or(
          and(eq(friendships.userLowId, normalizedViewer), inArray(friendships.userHighId, otherIds)),
          and(eq(friendships.userHighId, normalizedViewer), inArray(friendships.userLowId, otherIds)),
        ),
      ),
    db
      .select({
        followerId: follows.followerId,
        followingId: follows.followingId,
      })
      .from(follows)
      .where(
        or(
          and(eq(follows.followerId, normalizedViewer), inArray(follows.followingId, otherIds)),
          and(eq(follows.followingId, normalizedViewer), inArray(follows.followerId, otherIds)),
        ),
      ),
  ]);

  for (const row of friendshipRows) {
    const low = row.userLowId.toLowerCase();
    const high = row.userHighId.toLowerCase();
    const peerId = low === normalizedViewer ? high : low;
    const entry = result.get(peerId);
    if (!entry) {
      continue;
    }

    if (row.status === 'ACCEPTED') {
      entry.friendshipStatus = 'FRIENDS';
    } else {
      entry.friendshipStatus =
        row.requesterId.toLowerCase() === normalizedViewer
          ? 'PENDING_OUTGOING'
          : 'PENDING_INCOMING';
    }
  }

  for (const row of followRows) {
    const follower = row.followerId.toLowerCase();
    const following = row.followingId.toLowerCase();
    if (follower === normalizedViewer) {
      const entry = result.get(following);
      if (entry) {
        entry.isFollowing = true;
      }
    } else if (following === normalizedViewer) {
      const entry = result.get(follower);
      if (entry) {
        entry.isFollowedBy = true;
      }
    }
  }

  return result;
}

/**
 * Returns true if `userA` and `userB` share an `ACCEPTED` mutual friendship.
 * Reusable helper for post visibility checks (`P3-S2`).
 */
export async function areAcceptedFriends(
  db: Pick<Database, 'select'>,
  userA: string,
  userB: string,
): Promise<boolean> {
  const normalizedA = userA.trim().toLowerCase();
  const normalizedB = userB.trim().toLowerCase();
  if (normalizedA === normalizedB) {
    return false;
  }

  const [lowId, highId] = canonicalUserPair(normalizedA, normalizedB);
  const [row] = await db
    .select({ id: friendships.id })
    .from(friendships)
    .where(
      and(
        eq(friendships.userLowId, lowId),
        eq(friendships.userHighId, highId),
        eq(friendships.status, 'ACCEPTED'),
      ),
    )
    .limit(1);

  return Boolean(row);
}

/**
 * Returns all accepted friend user IDs for `userId`.
 * Reusable helper for newsfeed composition (`P3-S3`).
 */
export async function getAcceptedFriendIds(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<string[]> {
  const normalized = userId.trim().toLowerCase();
  const rows = await db
    .select({
      userLowId: friendships.userLowId,
      userHighId: friendships.userHighId,
    })
    .from(friendships)
    .where(
      and(
        eq(friendships.status, 'ACCEPTED'),
        or(eq(friendships.userLowId, normalized), eq(friendships.userHighId, normalized)),
      ),
    );

  return rows.map((row) =>
    row.userLowId.toLowerCase() === normalized ? row.userHighId : row.userLowId,
  );
}

/**
 * Returns all user IDs that `userId` follows (independent of `friendships`).
 * Reusable helper for newsfeed composition (`P3-S3`).
 */
export async function getFollowingIds(
  db: Pick<Database, 'select'>,
  userId: string,
): Promise<string[]> {
  const normalized = userId.trim().toLowerCase();
  const rows = await db
    .select({ followingId: follows.followingId })
    .from(follows)
    .where(eq(follows.followerId, normalized));

  return rows.map((row) => row.followingId);
}
