import { type Database, desc, eq, getDb, posts, users } from '@repo/db';
import { createLogger, type Logger } from '@repo/shared/server';
import type { MetadataRoute } from 'next';
import {
  buildCanonicalUrl,
  resolveSiteUrl,
  SITEMAP_MAX_PUBLIC_POSTS,
  SITEMAP_MAX_USERS,
} from './seo';

export interface BuildSitemapDeps {
  db?: Database;
  siteUrl?: string;
  maxUsers?: number;
  maxPosts?: number;
  logger?: Logger;
}

/**
 * Builds dynamic `/sitemap.xml` entries backed by indexed PostgreSQL projections:
 * - Public user profiles (`users.username`, `users.updated_at` via `users_updated_at_idx`)
 * - Public posts only (`posts.id`, `posts.updated_at` WHERE `visibility = 'PUBLIC'`
 *   via partial index `posts_public_updated_at_idx`)
 *
 * Strictly excludes the authenticated-only root Newsfeed (`/`), `FRIENDS`/`ONLY_ME` posts,
 * auth/private routes, and private user columns.
 */
export async function buildSitemapEntries(
  deps: BuildSitemapDeps = {},
): Promise<MetadataRoute.Sitemap> {
  const siteUrl = resolveSiteUrl(deps.siteUrl);
  const maxUsers = Math.max(0, Math.min(deps.maxUsers ?? SITEMAP_MAX_USERS, SITEMAP_MAX_USERS));
  const maxPosts = Math.max(
    0,
    Math.min(deps.maxPosts ?? SITEMAP_MAX_PUBLIC_POSTS, SITEMAP_MAX_PUBLIC_POSTS),
  );
  const logger = deps.logger ?? createLogger('sitemap');

  try {
    const db = deps.db ?? getDb();

    const [userRows, postRows] = await Promise.all([
      maxUsers > 0
        ? db
            .select({
              username: users.username,
              updatedAt: users.updatedAt,
            })
            .from(users)
            .orderBy(desc(users.updatedAt))
            .limit(maxUsers)
        : Promise.resolve([]),
      maxPosts > 0
        ? db
            .select({
              id: posts.id,
              updatedAt: posts.updatedAt,
            })
            .from(posts)
            .where(eq(posts.visibility, 'PUBLIC'))
            .orderBy(desc(posts.updatedAt))
            .limit(maxPosts)
        : Promise.resolve([]),
    ]);

    const entries: MetadataRoute.Sitemap = [];

    for (const user of userRows) {
      const normalizedUsername = user.username.trim().toLowerCase();
      if (!normalizedUsername) {
        continue;
      }

      entries.push({
        url: buildCanonicalUrl(`/u/${normalizedUsername}`, siteUrl),
        lastModified: user.updatedAt,
        changeFrequency: 'weekly',
        priority: 0.7,
      });
    }

    for (const post of postRows) {
      entries.push({
        url: buildCanonicalUrl(`/posts/${post.id}`, siteUrl),
        lastModified: post.updatedAt,
        changeFrequency: 'weekly',
        priority: 0.8,
      });
    }

    return entries;
  } catch (error) {
    logger.warn('Failed to load sitemap entries from PostgreSQL; degrading to empty sitemap', {
      error,
    });
    return [];
  }
}
