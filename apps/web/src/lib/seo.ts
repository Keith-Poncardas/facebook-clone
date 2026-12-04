import { APP_NAME } from '@repo/shared';
import type { Metadata, MetadataRoute } from 'next';
import { buildPostMetaDescription, type PostDto, type PostMediaDto } from './post-types';
import type { PublicUserProfile } from './profiles';

export const DEFAULT_SITE_URL = 'http://localhost:3000';

export const DEFAULT_SITE_DESCRIPTION =
  'Connect with friends, share updates, and message in real time on SocialBook.';

export const NOINDEX_ROBOTS = {
  index: false,
  follow: false,
} as const;

export const INDEX_FOLLOW_ROBOTS = {
  index: true,
  follow: true,
} as const;

export const SITEMAP_MAX_USERS = 10_000;
export const SITEMAP_MAX_PUBLIC_POSTS = 10_000;

export const ROBOTS_DISALLOW_PATHS = [
  '/feed',
  '/friends',
  '/messages',
  '/notifications',
  '/search',
  '/settings',
  '/stories',
  '/api',
  '/auth',
] as const;

/**
 * Resolves the canonical public site origin from `NEXT_PUBLIC_APP_URL` (or an explicit override).
 * Normalizes trailing slashes and safely falls back to `http://localhost:3000` when unset/invalid
 * in isolated build or unit-test environments.
 */
export function resolveSiteUrl(rawUrl?: string): string {
  const runtimeAppUrl = process.env['NEXT_PUBLIC_APP_URL'];
  const candidate = (rawUrl ?? runtimeAppUrl ?? '').trim();
  if (!candidate) {
    return DEFAULT_SITE_URL;
  }

  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin &&
      parsed.origin !== 'null'
    ) {
      return parsed.origin;
    }
  } catch {
    // Fall back safely below
  }

  return DEFAULT_SITE_URL;
}

/**
 * Builds an absolute canonical URL for a pathname, stripping query strings, hash fragments,
 * duplicate slashes, and trailing slashes on non-root routes.
 */
export function buildCanonicalUrl(pathname: string, siteUrl?: string): string {
  const origin = resolveSiteUrl(siteUrl);
  const withoutFragment = pathname.split('#')[0] ?? '';
  const withoutQuery = withoutFragment.split('?')[0] ?? '';
  const collapsed = `/${withoutQuery.trim().replace(/^\/+/, '').replace(/\/{2,}/g, '/')}`;
  const cleanPath = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : '/';

  return new URL(cleanPath, origin).toString();
}

/**
 * Validates that a metadata image URL uses an explicit `http:` or `https:` scheme.
 */
export function sanitizeMetadataImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Collapses whitespace/newlines and truncates text cleanly for `<meta name="description">`.
 */
export function truncateMetaDescription(
  text: string | null | undefined,
  maxLength = 160,
): string | null {
  if (!text) {
    return null;
  }

  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return null;
  }

  if (collapsed.length <= maxLength) {
    return collapsed;
  }

  const cutoff = Math.max(1, maxLength - 3);
  return `${collapsed.slice(0, cutoff).trimEnd()}...`;
}

export function buildRootMetadata(siteUrl?: string): Metadata {
  const origin = resolveSiteUrl(siteUrl);

  return {
    metadataBase: new URL(origin),
    applicationName: APP_NAME,
    title: {
      default: APP_NAME,
      template: `%s | ${APP_NAME}`,
    },
    description: DEFAULT_SITE_DESCRIPTION,
    openGraph: {
      type: 'website',
      siteName: APP_NAME,
      locale: 'en_US',
      title: APP_NAME,
      description: DEFAULT_SITE_DESCRIPTION,
    },
    twitter: {
      card: 'summary',
      title: APP_NAME,
      description: DEFAULT_SITE_DESCRIPTION,
    },
  };
}

export function buildHomeMetadata(siteUrl?: string): Metadata {
  const canonicalUrl = buildCanonicalUrl('/', siteUrl);

  return {
    title: APP_NAME,
    description: DEFAULT_SITE_DESCRIPTION,
    alternates: {
      canonical: '/',
    },
    openGraph: {
      type: 'website',
      url: canonicalUrl,
      siteName: APP_NAME,
      locale: 'en_US',
      title: APP_NAME,
      description: DEFAULT_SITE_DESCRIPTION,
    },
    twitter: {
      card: 'summary',
      title: APP_NAME,
      description: DEFAULT_SITE_DESCRIPTION,
    },
    robots: INDEX_FOLLOW_ROBOTS,
  };
}

export function buildProfileMetadata(
  profile: PublicUserProfile | null,
  siteUrl?: string,
): Metadata {
  if (!profile) {
    return {
      title: 'Profile Not Found',
      robots: NOINDEX_ROBOTS,
      openGraph: null,
      twitter: null,
    };
  }

  const normalizedUsername = profile.username.trim().toLowerCase();
  const canonicalPath = `/u/${normalizedUsername}`;
  const canonicalUrl = buildCanonicalUrl(canonicalPath, siteUrl);
  const shortTitle = `${profile.name} (@${normalizedUsername})`;
  const fullTitle = `${shortTitle} | ${APP_NAME}`;
  const description =
    truncateMetaDescription(profile.bio, 160) ??
    `View ${profile.name} (@${normalizedUsername}) on ${APP_NAME}.`;
  const safeAvatarUrl = sanitizeMetadataImageUrl(profile.image);

  return {
    title: shortTitle,
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      type: 'profile',
      url: canonicalUrl,
      siteName: APP_NAME,
      title: fullTitle,
      description,
      username: normalizedUsername,
      ...(safeAvatarUrl
        ? {
            images: [
              {
                url: safeAvatarUrl,
                alt: `${profile.name}'s profile picture`,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: 'summary',
      title: fullTitle,
      description,
      ...(safeAvatarUrl ? { images: [safeAvatarUrl] } : {}),
    },
    robots: INDEX_FOLLOW_ROBOTS,
  };
}

interface ResolvedMetadataImage {
  url: string;
  alt: string;
  width?: number;
  height?: number;
}

function mapPostMediaToOgImages(
  media: readonly PostMediaDto[],
  authorName: string,
): ResolvedMetadataImage[] {
  const images: ResolvedMetadataImage[] = [];

  for (const item of media.slice(0, 4)) {
    const safeUrl = sanitizeMetadataImageUrl(item.secureUrl);
    if (!safeUrl) {
      continue;
    }

    images.push({
      url: safeUrl,
      alt: `Photo ${images.length + 1} by ${authorName}`,
      ...(typeof item.width === 'number' && item.width > 0 ? { width: item.width } : {}),
      ...(typeof item.height === 'number' && item.height > 0 ? { height: item.height } : {}),
    });
  }

  return images;
}

export function buildPostMetadata(post: PostDto | null, siteUrl?: string): Metadata {
  if (!post) {
    return {
      title: 'Post Not Found',
      robots: NOINDEX_ROBOTS,
      openGraph: null,
      twitter: null,
    };
  }

  // Strictly prevent private (FRIENDS / ONLY_ME) post content or images from leaking into meta tags
  if (post.visibility !== 'PUBLIC') {
    return {
      title: 'Private Post',
      robots: NOINDEX_ROBOTS,
      openGraph: null,
      twitter: null,
    };
  }

  const canonicalPath = `/posts/${post.id}`;
  const canonicalUrl = buildCanonicalUrl(canonicalPath, siteUrl);
  const fullTitle = `${post.author.name} (@${post.author.username}) on ${APP_NAME}`;
  const description = buildPostMetaDescription(post);

  const directMediaImages = mapPostMediaToOgImages(post.media, post.author.name);
  const sharedMediaImages =
    directMediaImages.length === 0 && post.isShare && post.sharedPost?.status === 'AVAILABLE'
      ? mapPostMediaToOgImages(post.sharedPost.post.media, post.sharedPost.post.author.name)
      : [];
  const mediaImages = directMediaImages.length > 0 ? directMediaImages : sharedMediaImages;
  const hasMediaPhotos = mediaImages.length > 0;

  const fallbackAvatarUrl = hasMediaPhotos ? null : sanitizeMetadataImageUrl(post.author.image);
  const ogImages: ResolvedMetadataImage[] = hasMediaPhotos
    ? mediaImages
    : fallbackAvatarUrl
      ? [{ url: fallbackAvatarUrl, alt: `${post.author.name}'s profile picture` }]
      : [];

  return {
    title: {
      absolute: fullTitle,
    },
    description,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      type: 'article',
      url: canonicalUrl,
      siteName: APP_NAME,
      title: fullTitle,
      description,
      publishedTime: post.createdAt,
      modifiedTime: post.editedAt ?? post.updatedAt,
      authors: [buildCanonicalUrl(`/u/${post.author.username}`, siteUrl)],
      ...(ogImages.length > 0 ? { images: ogImages } : {}),
    },
    twitter: {
      card: hasMediaPhotos ? 'summary_large_image' : 'summary',
      title: fullTitle,
      description,
      ...(ogImages.length > 0 ? { images: ogImages.map((img) => img.url) } : {}),
    },
    robots: INDEX_FOLLOW_ROBOTS,
  };
}

export function buildRobotsConfig(siteUrl?: string): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [...ROBOTS_DISALLOW_PATHS],
      },
    ],
    sitemap: buildCanonicalUrl('/sitemap.xml', siteUrl),
  };
}
