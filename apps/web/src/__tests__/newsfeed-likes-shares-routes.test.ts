// @vitest-environment node
import { AppError, LIMITS } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import {
  createGetFeedRouteHandler,
  createLikePostRouteHandler,
  createSharePostRouteHandler,
  createUnlikePostRouteHandler,
} from '@/lib/post-route-handlers';
import { type PostDto } from '@/lib/post-types';

const VIEWER_ID = '0195a000-0000-7000-8000-000000000010';
const POST_ID = '0195a000-0000-7000-8000-000000000100';
const SHARE_ID = '0195a000-0000-7000-8000-000000000200';

function makeSession(userId = VIEWER_ID): ActiveSession {
  return {
    session: {
      id: '0195a000-0000-7000-8000-000000000999',
      userId,
      createdAt: new Date('2026-12-02T00:00:00.000Z'),
      expiresAt: new Date('2026-12-09T00:00:00.000Z'),
    },
    user: {
      id: userId,
      name: 'Alice Demo',
      email: 'alice@example.com',
      username: 'alicedemo',
      image: null,
      bio: null,
      themePreference: 'system',
    },
  };
}

function makeSampleSharePost(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: SHARE_ID,
    author: {
      id: VIEWER_ID,
      name: 'Alice Demo',
      username: 'alicedemo',
      image: null,
    },
    content: 'Worth reading!',
    visibility: 'PUBLIC',
    isShare: true,
    sharedPostId: POST_ID,
    sharedPost: {
      status: 'AVAILABLE',
      post: {
        id: POST_ID,
        author: {
          id: '0195a000-0000-7000-8000-000000000020',
          name: 'Bob Author',
          username: 'bobauthor',
          image: null,
        },
        content: 'Original public post',
        visibility: 'PUBLIC',
        media: [],
        editedAt: null,
        createdAt: '2026-12-02T04:00:00.000Z',
      },
    },
    media: [],
    counts: { likes: 0, comments: 0, shares: 0 },
    viewerHasLiked: false,
    isAuthor: true,
    editedAt: null,
    createdAt: '2026-12-02T05:00:00.000Z',
    updatedAt: '2026-12-02T05:00:00.000Z',
    ...overrides,
  };
}

describe('P3-S3 newsfeed, likes & shares route handlers', () => {
  it('GET /api/feed requires authentication, validates pagination params, and returns no-store JSON', async () => {
    const unauthHandler = createGetFeedRouteHandler({
      requireSession: async () => {
        throw AppError.unauthorized();
      },
    });
    const unauthRes = await unauthHandler(new Request('http://localhost:3000/api/feed'));
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get('Cache-Control')).toBe('no-store');

    const listFeed = vi.fn(async () => ({ items: [makeSampleSharePost()], nextCursor: 'next-tok' }));
    const handler = createGetFeedRouteHandler({
      requireSession: async () => makeSession(),
      listFeed,
    });

    const defaultRes = await handler(new Request('http://localhost:3000/api/feed'));
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.headers.get('Cache-Control')).toBe('no-store');
    expect(listFeed).toHaveBeenCalledWith(VIEWER_ID, {
      limit: LIMITS.DEFAULT_PAGE_SIZE,
      cursor: undefined,
    });

    const pagedRes = await handler(
      new Request('http://localhost:3000/api/feed?limit=5&cursor=abc123'),
    );
    expect(pagedRes.status).toBe(200);
    expect(listFeed).toHaveBeenCalledWith(VIEWER_ID, { limit: 5, cursor: 'abc123' });

    const badLimitRes = await handler(new Request('http://localhost:3000/api/feed?limit=100'));
    expect(badLimitRes.status).toBe(400);

    const badCursorHandler = createGetFeedRouteHandler({
      requireSession: async () => makeSession(),
      listFeed: async () => {
        throw AppError.badRequest('Invalid pagination cursor.');
      },
    });
    const badCursorRes = await badCursorHandler(
      new Request('http://localhost:3000/api/feed?cursor=not-valid'),
    );
    expect(badCursorRes.status).toBe(400);
  });

  it('POST and DELETE /api/posts/[id]/like enforce CSRF, auth, 404/429, and return no-store JSON', async () => {
    const csrfHandler = createLikePostRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Invalid request origin.');
      },
    });
    const csrfRes = await csrfHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/like`, { method: 'POST' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(csrfRes.status).toBe(403);

    const likeMutate = vi.fn(async () => ({ postId: POST_ID, liked: true, likesCount: 4 }));
    const likeHandler = createLikePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      mutate: likeMutate,
    });
    const likeRes = await likeHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/like`, { method: 'POST' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(likeRes.status).toBe(200);
    expect(likeRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await likeRes.json()).toEqual({ postId: POST_ID, liked: true, likesCount: 4 });
    expect(likeMutate).toHaveBeenCalledWith(VIEWER_ID, POST_ID);

    const unlikeMutate = vi.fn(async () => ({ postId: POST_ID, liked: false, likesCount: 3 }));
    const unlikeHandler = createUnlikePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      mutate: unlikeMutate,
    });
    const unlikeRes = await unlikeHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/like`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(unlikeRes.status).toBe(200);
    expect(unlikeRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await unlikeRes.json()).toEqual({ postId: POST_ID, liked: false, likesCount: 3 });

    const notFoundHandler = createLikePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      mutate: async () => {
        throw AppError.notFound('Post not found.');
      },
    });
    const notFoundRes = await notFoundHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/like`, { method: 'POST' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(notFoundRes.status).toBe(404);

    const rlHandler = createLikePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      mutate: async () => {
        throw AppError.rateLimited(30, { 'Retry-After': '30' });
      },
    });
    const rlRes = await rlHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/like`, { method: 'POST' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('Retry-After')).toBe('30');
  });

  it('POST /api/posts/[id]/share validates payload, allows empty body repost, and returns 201 or 403', async () => {
    const share = vi.fn(async () => ({
      post: makeSampleSharePost(),
      sharedOriginalPostId: POST_ID,
      originalSharesCount: 1,
    }));
    const handler = createSharePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      share,
    });

    // Empty body plain repost defaults to PUBLIC
    const emptyBodyRes = await handler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/share`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(emptyBodyRes.status).toBe(201);
    expect(emptyBodyRes.headers.get('Cache-Control')).toBe('no-store');
    expect(share).toHaveBeenCalledWith(VIEWER_ID, POST_ID, { visibility: 'PUBLIC' });

    // Quote-share with commentary & FRIENDS visibility
    const quoteRes = await handler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '  Worth reading! ', visibility: 'FRIENDS' }),
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(quoteRes.status).toBe(201);
    expect(share).toHaveBeenLastCalledWith(VIEWER_ID, POST_ID, {
      content: 'Worth reading!',
      visibility: 'FRIENDS',
    });

    // Rejects unknown fields like mediaAssetIds
    const badExtraRes = await handler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaAssetIds: [POST_ID] }),
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(badExtraRes.status).toBe(400);

    // Non-public target returns 403 Forbidden
    const forbiddenHandler = createSharePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      share: async () => {
        throw AppError.forbidden('Only public posts can be shared.');
      },
    });
    const forbiddenRes = await forbiddenHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Try share' }),
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(forbiddenRes.status).toBe(403);
  });
});
