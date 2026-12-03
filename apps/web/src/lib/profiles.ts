import {
  and,
  count,
  type Database,
  eq,
  follows,
  friendships,
  getDb,
  or,
  posts,
  PUBLIC_USER_COLUMNS,
  users,
} from '@repo/db';
import { REDIS_KEYS, REDIS_TTLS, usernameSchema } from '@repo/shared';
import { createLogger, getRedisClient, type Logger } from '@repo/shared/server';
import { type BetterAuthRedisClientLike } from './auth-storage';

export interface PublicUserProfile {
  id: string;
  name: string;
  username: string;
  image: string | null;
  bio: string | null;
  createdAt: string;
  counts: {
    friends: number;
    followers: number;
    following: number;
    publicPosts: number;
  };
}

export interface GetPublicProfileDeps {
  db?: Database;
  redis?: Pick<BetterAuthRedisClientLike, 'get' | 'set'> | null;
  keyPrefix?: string;
  logger?: Logger;
}

/**
 * Fetches a safe public profile by username using strictly `PUBLIC_USER_COLUMNS`
 * (never querying or serializing private fields like `email` or `accounts`).
 * Uses a 60s Redis read cache (`cache:profile:<username>`) with safe DB fallback.
 */
export async function getPublicProfileByUsername(
  rawUsername: string,
  deps: GetPublicProfileDeps = {},
): Promise<PublicUserProfile | null> {
  const normalized = rawUsername.trim().toLowerCase();
  if (!usernameSchema.safeParse(normalized).success) {
    return null;
  }

  const logger = deps.logger ?? createLogger('profiles');
  const prefix = deps.keyPrefix ?? '';
  const cacheKey = `${prefix}${REDIS_KEYS.profileCache(normalized)}`;
  const redis = deps.redis === undefined ? getRedisClient() : deps.redis;

  if (redis) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached) as PublicUserProfile;
        if (parsed && typeof parsed.id === 'string' && parsed.username === normalized) {
          return parsed;
        }
      }
    } catch (error) {
      logger.warn('Redis public profile cache read failed; falling back to PostgreSQL', {
        error,
      });
    }
  }

  const db = deps.db ?? getDb();
  const [userRow] = await db
    .select(PUBLIC_USER_COLUMNS)
    .from(users)
    .where(eq(users.username, normalized))
    .limit(1);

  if (!userRow) {
    return null;
  }

  const [friendsAgg, followersAgg, followingAgg, publicPostsAgg] = await Promise.all([
    db
      .select({ value: count() })
      .from(friendships)
      .where(
        and(
          eq(friendships.status, 'ACCEPTED'),
          or(eq(friendships.userLowId, userRow.id), eq(friendships.userHighId, userRow.id)),
        ),
      ),
    db
      .select({ value: count() })
      .from(follows)
      .where(eq(follows.followingId, userRow.id)),
    db
      .select({ value: count() })
      .from(follows)
      .where(eq(follows.followerId, userRow.id)),
    db
      .select({ value: count() })
      .from(posts)
      .where(and(eq(posts.authorId, userRow.id), eq(posts.visibility, 'PUBLIC'))),
  ]);

  const profile: PublicUserProfile = {
    id: userRow.id,
    name: userRow.name,
    username: userRow.username,
    image: userRow.image,
    bio: userRow.bio,
    createdAt: userRow.createdAt.toISOString(),
    counts: {
      friends: Number(friendsAgg[0]?.value ?? 0),
      followers: Number(followersAgg[0]?.value ?? 0),
      following: Number(followingAgg[0]?.value ?? 0),
      publicPosts: Number(publicPostsAgg[0]?.value ?? 0),
    },
  };

  if (redis) {
    try {
      await redis.set(
        cacheKey,
        JSON.stringify(profile),
        'EX',
        REDIS_TTLS.PROFILE_CACHE_SECONDS,
      );
    } catch (error) {
      logger.warn('Redis public profile cache write failed', { error });
    }
  }

  return profile;
}
