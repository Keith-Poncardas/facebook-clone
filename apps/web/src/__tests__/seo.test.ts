import type { Database } from '@repo/db';
import type { Logger } from '@repo/shared/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { metadata as signInMetadata } from '@/app/auth/sign-in/page';
import { metadata as signUpMetadata } from '@/app/auth/sign-up/page';
import { metadata as feedMetadata } from '@/app/feed/page';
import { metadata as friendsMetadata } from '@/app/friends/page';
import { metadata as messagesMetadata } from '@/app/messages/page';
import { metadata as notificationsMetadata } from '@/app/notifications/page';
import robotsRoute from '@/app/robots';
import { metadata as searchMetadata } from '@/app/search/page';
import { metadata as settingsMetadata } from '@/app/settings/page';
import { metadata as storyDetailMetadata } from '@/app/stories/[id]/page';
import type { PostDto } from '@/lib/post-types';
import type { PublicUserProfile } from '@/lib/profiles';
import {
  buildCanonicalUrl,
  buildHomeMetadata,
  buildPostMetadata,
  buildProfileMetadata,
  buildRobotsConfig,
  buildRootMetadata,
  DEFAULT_SITE_URL,
  INDEX_FOLLOW_ROBOTS,
  NOINDEX_ROBOTS,
  resolveSiteUrl,
  ROBOTS_DISALLOW_PATHS,
  sanitizeMetadataImageUrl,
  truncateMetaDescription,
} from '@/lib/seo';
import { buildSitemapEntries } from '@/lib/sitemap';

const SITE_URL = 'https://socialbook.example.com';

function createSampleProfile(overrides: Partial<PublicUserProfile> = {}): PublicUserProfile {
  return {
    id: '01950000-0000-7000-8000-000000000001',
    name: 'Alice Wonder',
    username: 'alice_wonder',
    image: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg',
    bio: 'Building thoughtful social tools.\nLoves coffee and photography.',
    createdAt: '2026-01-15T10:00:00.000Z',
    counts: {
      friends: 12,
      followers: 45,
      following: 20,
      publicPosts: 8,
    },
    ...overrides,
  };
}

function createSamplePost(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: '01950000-0000-7000-8000-000000000101',
    author: {
      id: '01950000-0000-7000-8000-000000000001',
      name: 'Alice Wonder',
      username: 'alice_wonder',
      image: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg',
    },
    content: 'Exploring the coastline at sunrise today!',
    visibility: 'PUBLIC',
    isShare: false,
    sharedPostId: null,
    sharedPost: null,
    media: [],
    counts: {
      likes: 4,
      comments: 2,
      shares: 1,
    },
    viewerHasLiked: false,
    isAuthor: false,
    editedAt: null,
    createdAt: '2026-06-01T08:00:00.000Z',
    updatedAt: '2026-06-01T08:00:00.000Z',
    ...overrides,
  };
}

function createMockSitemapDb(options: {
  userRows?: Array<{ username: string; updatedAt: Date }>;
  postRows?: Array<{ id: string; updatedAt: Date }>;
  shouldThrow?: boolean;
}) {
  const limitCalls: number[] = [];
  let callIndex = 0;

  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => {
        const currentCall = callIndex++;
        if (currentCall === 0) {
          return {
            orderBy: vi.fn(() => ({
              limit: vi.fn(async (n: number) => {
                limitCalls.push(n);
                if (options.shouldThrow) {
                  throw new Error('ECONNREFUSED postgres://secret@db');
                }
                return options.userRows ?? [];
              }),
            })),
          };
        }
        return {
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              limit: vi.fn(async (n: number) => {
                limitCalls.push(n);
                if (options.shouldThrow) {
                  throw new Error('ECONNREFUSED postgres://secret@db');
                }
                return options.postRows ?? [];
              }),
            })),
          })),
        };
      }),
    })),
  };

  return { db: db as unknown as Database, limitCalls };
}

describe('P6-S1 SEO Helpers, Metadata Builders, Robots & Sitemap', () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  describe('resolveSiteUrl & buildCanonicalUrl', () => {
    it('normalizes trailing slashes and paths to exact http(s) origin', () => {
      expect(resolveSiteUrl('https://socialbook.example.com/')).toBe(
        'https://socialbook.example.com',
      );
      expect(resolveSiteUrl('https://socialbook.example.com/sub/path?x=1')).toBe(
        'https://socialbook.example.com',
      );
      expect(resolveSiteUrl('http://127.0.0.1:3100/')).toBe('http://127.0.0.1:3100');
    });

    it('falls back safely to localhost when unset or non-http(s)', () => {
      delete process.env.NEXT_PUBLIC_APP_URL;
      expect(resolveSiteUrl()).toBe(DEFAULT_SITE_URL);
      expect(resolveSiteUrl('')).toBe(DEFAULT_SITE_URL);
      expect(resolveSiteUrl('javascript:alert(1)')).toBe(DEFAULT_SITE_URL);
      expect(resolveSiteUrl('not-a-valid-url')).toBe(DEFAULT_SITE_URL);
    });

    it('builds clean canonical URLs stripping query params, hash fragments, and duplicate slashes', () => {
      expect(buildCanonicalUrl('/', SITE_URL)).toBe('https://socialbook.example.com/');
      expect(buildCanonicalUrl('/u/alice_wonder/', SITE_URL)).toBe(
        'https://socialbook.example.com/u/alice_wonder',
      );
      expect(
        buildCanonicalUrl(
          '/posts/01950000-0000-7000-8000-000000000101?comment=01950000-0000-7000-8000-000000000202#comment-01950000-0000-7000-8000-000000000202',
          SITE_URL,
        ),
      ).toBe('https://socialbook.example.com/posts/01950000-0000-7000-8000-000000000101');
      expect(buildCanonicalUrl('///sitemap.xml', `${SITE_URL}/`)).toBe(
        'https://socialbook.example.com/sitemap.xml',
      );
    });
  });

  describe('sanitizeMetadataImageUrl & truncateMetaDescription', () => {
    it('accepts only http(s) URLs and rejects unsafe schemes', () => {
      expect(sanitizeMetadataImageUrl('https://res.cloudinary.com/demo/a.jpg')).toBe(
        'https://res.cloudinary.com/demo/a.jpg',
      );
      expect(sanitizeMetadataImageUrl('javascript:alert(1)')).toBeNull();
      expect(sanitizeMetadataImageUrl('data:image/png;base64,abc')).toBeNull();
      expect(sanitizeMetadataImageUrl('   ')).toBeNull();
      expect(sanitizeMetadataImageUrl(null)).toBeNull();
    });

    it('collapses whitespace and truncates long descriptions cleanly', () => {
      expect(truncateMetaDescription('  Line one\n\n  Line two  ', 160)).toBe('Line one Line two');
      const longText = 'A'.repeat(220);
      const truncated = truncateMetaDescription(longText, 160);
      expect(truncated).not.toBeNull();
      expect(truncated!.length).toBeLessThanOrEqual(160);
      expect(truncated!.endsWith('...')).toBe(true);
      expect(truncateMetaDescription('   ')).toBeNull();
    });
  });

  describe('buildRootMetadata & buildHomeMetadata', () => {
    it('sets metadataBase, title template, Open Graph, Twitter, and indexable home canonical', () => {
      const root = buildRootMetadata(`${SITE_URL}/`);
      expect(root.metadataBase?.toString()).toBe('https://socialbook.example.com/');
      expect(root.applicationName).toBe('SocialBook');
      expect(root.openGraph).toMatchObject({
        type: 'website',
        siteName: 'SocialBook',
      });
      expect(root.twitter).toMatchObject({ card: 'summary' });

      const home = buildHomeMetadata(SITE_URL);
      expect(home.alternates).toEqual({ canonical: '/' });
      expect(home.robots).toEqual(INDEX_FOLLOW_ROBOTS);
      expect(home.openGraph).toMatchObject({
        type: 'website',
        url: 'https://socialbook.example.com/',
        siteName: 'SocialBook',
      });
    });
  });

  describe('buildProfileMetadata', () => {
    it('builds profile Open Graph, Twitter, lowercase canonical, and avatar image metadata', () => {
      const profile = createSampleProfile({ username: 'Alice_Wonder' });
      const meta = buildProfileMetadata(profile, SITE_URL);

      expect(meta.title).toBe('Alice Wonder (@alice_wonder)');
      expect(meta.description).toBe('Building thoughtful social tools. Loves coffee and photography.');
      expect(meta.alternates).toEqual({ canonical: '/u/alice_wonder' });
      expect(meta.robots).toEqual(INDEX_FOLLOW_ROBOTS);
      expect(meta.openGraph).toMatchObject({
        type: 'profile',
        url: 'https://socialbook.example.com/u/alice_wonder',
        siteName: 'SocialBook',
        username: 'alice_wonder',
        images: [
          {
            url: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg',
            alt: "Alice Wonder's profile picture",
          },
        ],
      });
      expect(meta.twitter).toMatchObject({
        card: 'summary',
        images: ['https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg'],
      });
    });

    it('uses safe fallback description and omits images when bio/avatar are absent', () => {
      const profile = createSampleProfile({ bio: null, image: null });
      const meta = buildProfileMetadata(profile, SITE_URL);

      expect(meta.description).toBe('View Alice Wonder (@alice_wonder) on SocialBook.');
      expect(meta.openGraph).not.toHaveProperty('images');
      expect(meta.twitter).not.toHaveProperty('images');
    });

    it('emits noindex, nofollow and omits OG/Twitter/canonical for missing profiles', () => {
      const meta = buildProfileMetadata(null, SITE_URL);

      expect(meta.title).toBe('Profile Not Found');
      expect(meta.robots).toEqual(NOINDEX_ROBOTS);
      expect(meta.openGraph).toBeNull();
      expect(meta.twitter).toBeNull();
      expect(meta.alternates).toBeUndefined();
    });
  });

  describe('buildPostMetadata', () => {
    it('builds article OG, absolute title without double suffix, and canonical for PUBLIC text posts', () => {
      const post = createSamplePost();
      const meta = buildPostMetadata(post, SITE_URL);

      expect(meta.title).toEqual({ absolute: 'Alice Wonder (@alice_wonder) on SocialBook' });
      expect(meta.description).toBe('Exploring the coastline at sunrise today!');
      expect(meta.alternates).toEqual({
        canonical: `/posts/${post.id}`,
      });
      expect(meta.robots).toEqual(INDEX_FOLLOW_ROBOTS);
      expect(meta.openGraph).toMatchObject({
        type: 'article',
        url: `https://socialbook.example.com/posts/${post.id}`,
        siteName: 'SocialBook',
        publishedTime: post.createdAt,
        modifiedTime: post.updatedAt,
        authors: ['https://socialbook.example.com/u/alice_wonder'],
      });
      expect(meta.twitter).toMatchObject({
        card: 'summary',
      });
    });

    it('uses summary_large_image and maps up to 4 verified photo attachments for PUBLIC photo posts', () => {
      const post = createSamplePost({
        media: [
          {
            id: 'm1',
            secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/photo1.jpg',
            mimeType: 'image/jpeg',
            width: 1200,
            height: 800,
            displayOrder: 0,
          },
          {
            id: 'm2',
            secureUrl: 'javascript:alert(1)',
            mimeType: 'image/jpeg',
            width: 100,
            height: 100,
            displayOrder: 1,
          },
          {
            id: 'm3',
            secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/photo2.jpg',
            mimeType: 'image/jpeg',
            width: 1000,
            height: 600,
            displayOrder: 2,
          },
        ],
      });
      const meta = buildPostMetadata(post, SITE_URL);

      expect(meta.twitter).toMatchObject({
        card: 'summary_large_image',
        images: [
          'https://res.cloudinary.com/demo/image/upload/v1/photo1.jpg',
          'https://res.cloudinary.com/demo/image/upload/v1/photo2.jpg',
        ],
      });
      expect(meta.openGraph).toMatchObject({
        images: [
          {
            url: 'https://res.cloudinary.com/demo/image/upload/v1/photo1.jpg',
            width: 1200,
            height: 800,
            alt: 'Photo 1 by Alice Wonder',
          },
          {
            url: 'https://res.cloudinary.com/demo/image/upload/v1/photo2.jpg',
            width: 1000,
            height: 600,
            alt: 'Photo 2 by Alice Wonder',
          },
        ],
      });
    });

    it('falls back to available PUBLIC shared post media and never leaks unavailable shared posts', () => {
      const shareWithMedia = createSamplePost({
        content: 'Check this out!',
        isShare: true,
        sharedPostId: '01950000-0000-7000-8000-000000000999',
        sharedPost: {
          status: 'AVAILABLE',
          post: {
            id: '01950000-0000-7000-8000-000000000999',
            author: { id: 'u2', name: 'Bob', username: 'bob', image: null },
            content: 'Original sunset photo',
            visibility: 'PUBLIC',
            media: [
              {
                id: 'sm1',
                secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/sunset.jpg',
                mimeType: 'image/jpeg',
                width: 800,
                height: 600,
                displayOrder: 0,
              },
            ],
            editedAt: null,
            createdAt: '2026-06-01T06:00:00.000Z',
          },
        },
      });
      const availableMeta = buildPostMetadata(shareWithMedia, SITE_URL);
      expect(availableMeta.twitter).toMatchObject({
        card: 'summary_large_image',
        images: ['https://res.cloudinary.com/demo/image/upload/v1/sunset.jpg'],
      });

      const shareUnavailable = createSamplePost({
        content: null,
        author: { id: 'u1', name: 'Alice Wonder', username: 'alice_wonder', image: null },
        isShare: true,
        sharedPostId: null,
        sharedPost: { status: 'UNAVAILABLE' },
      });
      const unavailableMeta = buildPostMetadata(shareUnavailable, SITE_URL);
      expect(unavailableMeta.twitter).toMatchObject({ card: 'summary' });
      expect(unavailableMeta.openGraph).not.toHaveProperty('images');
    });

    it('strictly emits noindex, nofollow with zero OG/description/canonical leakage for FRIENDS, ONLY_ME, and missing posts', () => {
      const friendsMeta = buildPostMetadata(
        createSamplePost({
          visibility: 'FRIENDS',
          content: 'Secret friends dinner details',
          media: [
            {
              id: 'm1',
              secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/private.jpg',
              mimeType: 'image/jpeg',
              width: 800,
              height: 600,
              displayOrder: 0,
            },
          ],
        }),
        SITE_URL,
      );
      expect(friendsMeta).toEqual({
        title: 'Private Post',
        robots: NOINDEX_ROBOTS,
        openGraph: null,
        twitter: null,
      });
      expect(JSON.stringify(friendsMeta)).not.toContain('Secret friends dinner');
      expect(JSON.stringify(friendsMeta)).not.toContain('private.jpg');

      const onlyMeMeta = buildPostMetadata(
        createSamplePost({ visibility: 'ONLY_ME', content: 'Personal diary note' }),
        SITE_URL,
      );
      expect(onlyMeMeta).toEqual({
        title: 'Private Post',
        robots: NOINDEX_ROBOTS,
        openGraph: null,
        twitter: null,
      });

      const missingMeta = buildPostMetadata(null, SITE_URL);
      expect(missingMeta).toEqual({
        title: 'Post Not Found',
        robots: NOINDEX_ROBOTS,
        openGraph: null,
        twitter: null,
      });
    });
  });

  describe('Private & Auth route noindex enforcement', () => {
    it('ensures every authenticated and auth route exports noindex, nofollow and suppresses OG/Twitter', () => {
      const privatePages = [
        { name: '/feed', meta: feedMetadata },
        { name: '/friends', meta: friendsMetadata },
        { name: '/messages', meta: messagesMetadata },
        { name: '/notifications', meta: notificationsMetadata },
        { name: '/search', meta: searchMetadata },
        { name: '/settings', meta: settingsMetadata },
        { name: '/stories/[id]', meta: storyDetailMetadata },
        { name: '/auth/sign-in', meta: signInMetadata },
        { name: '/auth/sign-up', meta: signUpMetadata },
      ];

      for (const page of privatePages) {
        expect(page.meta.robots, `${page.name} must emit noindex, nofollow`).toEqual(NOINDEX_ROBOTS);
        expect(page.meta.openGraph, `${page.name} must suppress openGraph`).toBeNull();
        expect(page.meta.twitter, `${page.name} must suppress twitter`).toBeNull();
      }
    });
  });

  describe('buildRobotsConfig & robots route', () => {
    it('disallows all private/auth/API routes and references sitemap.xml', () => {
      process.env.NEXT_PUBLIC_APP_URL = `${SITE_URL}/`;
      const config = buildRobotsConfig();
      const routeOutput = robotsRoute();

      expect(routeOutput).toEqual(config);
      expect(config.sitemap).toBe('https://socialbook.example.com/sitemap.xml');
      expect(config.rules).toEqual([
        {
          userAgent: '*',
          allow: '/',
          disallow: [...ROBOTS_DISALLOW_PATHS],
        },
      ]);

      for (const requiredDisallow of [
        '/feed',
        '/friends',
        '/messages',
        '/notifications',
        '/search',
        '/settings',
        '/stories',
        '/api',
        '/auth',
      ]) {
        expect(ROBOTS_DISALLOW_PATHS).toContain(requiredDisallow);
      }
    });
  });

  describe('buildSitemapEntries', () => {
    it('lists homepage, public profiles, and PUBLIC posts with normalized URLs and latest timestamps', async () => {
      const userTime = new Date('2026-06-02T12:00:00.000Z');
      const postTime = new Date('2026-06-03T15:30:00.000Z');
      const { db, limitCalls } = createMockSitemapDb({
        userRows: [{ username: 'Alice_Dev', updatedAt: userTime }],
        postRows: [{ id: '01950000-0000-7000-8000-000000000555', updatedAt: postTime }],
      });

      const entries = await buildSitemapEntries({
        db,
        siteUrl: `${SITE_URL}/`,
        maxUsers: 500,
        maxPosts: 750,
      });

      expect(limitCalls).toEqual([500, 750]);
      expect(entries).toEqual([
        {
          url: 'https://socialbook.example.com/',
          lastModified: postTime,
          changeFrequency: 'daily',
          priority: 1,
        },
        {
          url: 'https://socialbook.example.com/u/alice_dev',
          lastModified: userTime,
          changeFrequency: 'weekly',
          priority: 0.7,
        },
        {
          url: 'https://socialbook.example.com/posts/01950000-0000-7000-8000-000000000555',
          lastModified: postTime,
          changeFrequency: 'weekly',
          priority: 0.8,
        },
      ]);
    });

    it('returns homepage entry when database has no users or public posts', async () => {
      const fixedNow = new Date('2026-06-04T00:00:00.000Z');
      const { db } = createMockSitemapDb({ userRows: [], postRows: [] });

      const entries = await buildSitemapEntries({ db, siteUrl: SITE_URL, now: fixedNow });
      expect(entries).toEqual([
        {
          url: 'https://socialbook.example.com/',
          lastModified: fixedNow,
          changeFrequency: 'daily',
          priority: 1,
        },
      ]);
    });

    it('degrades safely to homepage entry on DB failure without leaking internal errors', async () => {
      const fixedNow = new Date('2026-06-04T00:00:00.000Z');
      const warn = vi.fn();
      const logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn,
        error: vi.fn(),
      } as unknown as Logger;
      const { db } = createMockSitemapDb({ shouldThrow: true });

      const entries = await buildSitemapEntries({
        db,
        siteUrl: SITE_URL,
        now: fixedNow,
        logger,
      });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(entries).toEqual([
        {
          url: 'https://socialbook.example.com/',
          lastModified: fixedNow,
          changeFrequency: 'daily',
          priority: 1,
        },
      ]);
    });
  });
});
