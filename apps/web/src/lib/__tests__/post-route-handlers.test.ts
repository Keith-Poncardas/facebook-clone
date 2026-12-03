// @vitest-environment node
import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '../auth-guards';
import {
  createDeletePostRouteHandler,
  createGetPostRouteHandler,
  createListUserPostsRouteHandler,
  createPostRouteHandler,
  createUpdatePostRouteHandler,
} from '../post-route-handlers';
import { type PostDto } from '../post-types';

const AUTHOR_ID = '0195a000-0000-7000-8000-000000000010';
const POST_ID = '0195a000-0000-7000-8000-000000000100';
const MEDIA_ID = '0195a000-0000-7000-8000-000000000200';

function makeSession(userId = AUTHOR_ID): ActiveSession {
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

function makeSamplePost(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: POST_ID,
    author: {
      id: AUTHOR_ID,
      name: 'Alice Demo',
      username: 'alicedemo',
      image: null,
    },
    content: 'Hello SocialBook!',
    visibility: 'PUBLIC',
    isShare: false,
    sharedPostId: null,
    sharedPost: null,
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

describe('post API route handlers', () => {
  it('POST /api/posts creates a post with 201 and Cache-Control: no-store', async () => {
    const create = vi.fn(async () => makeSamplePost());
    const handler = createPostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      create,
    });

    const response = await handler(
      new Request('http://localhost:3000/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: 'Hello SocialBook!',
          visibility: 'FRIENDS',
          mediaAssetIds: [MEDIA_ID],
        }),
      }),
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(create).toHaveBeenCalledWith(AUTHOR_ID, {
      content: 'Hello SocialBook!',
      visibility: 'FRIENDS',
      mediaAssetIds: [MEDIA_ID],
    });
    const body = (await response.json()) as { post: PostDto };
    expect(body.post.id).toBe(POST_ID);
  });

  it('POST /api/posts rejects unauthenticated (401), CSRF mismatch (403), empty post (400), foreign media (403), and rate limit (429)', async () => {
    const csrfHandler = createPostRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Invalid request origin.');
      },
    });
    const csrfRes = await csrfHandler(
      new Request('http://localhost:3000/api/posts', { method: 'POST', body: '{}' }),
    );
    expect(csrfRes.status).toBe(403);

    const authHandler = createPostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => {
        throw AppError.unauthorized();
      },
    });
    const authRes = await authHandler(
      new Request('http://localhost:3000/api/posts', { method: 'POST', body: '{}' }),
    );
    expect(authRes.status).toBe(401);

    const validationHandler = createPostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
    });
    const emptyRes = await validationHandler(
      new Request('http://localhost:3000/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: '   ', mediaAssetIds: [] }),
      }),
    );
    expect(emptyRes.status).toBe(400);

    const foreignMediaHandler = createPostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      create: async () => {
        throw AppError.forbidden('You do not have permission to attach this media asset.');
      },
    });
    const foreignRes = await foreignMediaHandler(
      new Request('http://localhost:3000/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaAssetIds: [MEDIA_ID] }),
      }),
    );
    expect(foreignRes.status).toBe(403);

    const rateLimitHandler = createPostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      create: async () => {
        throw AppError.rateLimited(45, { 'Retry-After': '45' });
      },
    });
    const rlRes = await rateLimitHandler(
      new Request('http://localhost:3000/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Spam' }),
      }),
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('Retry-After')).toBe('45');
  });

  it('GET /api/posts/[id] returns 200 when visible and 404 when missing or unauthorized', async () => {
    const visibleHandler = createGetPostRouteHandler({
      readSession: async () => null,
      getPost: async () => makeSamplePost({ isAuthor: false }),
    });
    const okRes = await visibleHandler(new Request(`http://localhost:3000/api/posts/${POST_ID}`), {
      params: Promise.resolve({ id: POST_ID }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('Cache-Control')).toBe('no-store');

    const hiddenHandler = createGetPostRouteHandler({
      readSession: async () => null,
      getPost: async () => null,
    });
    const hiddenRes = await hiddenHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}`),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(hiddenRes.status).toBe(404);
  });

  it('PATCH /api/posts/[id] enforces author-only 403 and rejects empty update payloads', async () => {
    const forbiddenHandler = createUpdatePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession('0195a000-0000-7000-8000-000000000099'),
      update: async () => {
        throw AppError.forbidden('You do not have permission to edit this post.');
      },
    });
    const forbiddenRes = await forbiddenHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'Hacked' }),
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(forbiddenRes.status).toBe(403);

    const emptyUpdateRes = await forbiddenHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(emptyUpdateRes.status).toBe(400);
  });

  it('DELETE /api/posts/[id] returns 200 on author delete and 403 for non-author', async () => {
    const okHandler = createDeletePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession(),
      remove: async () => ({ deleted: true, postId: POST_ID, removedPublicIds: ['pub_1'] }),
    });
    const okRes = await okHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ deleted: true, postId: POST_ID });

    const forbiddenHandler = createDeletePostRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: async () => makeSession('0195a000-0000-7000-8000-000000000099'),
      remove: async () => {
        throw AppError.forbidden('You do not have permission to delete this post.');
      },
    });
    const forbiddenRes = await forbiddenHandler(
      new Request(`http://localhost:3000/api/posts/${POST_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: POST_ID }) },
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it('GET /api/users/[username]/posts validates query params and forwards cursor + viewerId', async () => {
    const list = vi.fn(async () => ({ items: [makeSamplePost()], nextCursor: 'next-1' }));
    const handler = createListUserPostsRouteHandler({
      readSession: async () => makeSession(),
      list,
    });

    const okRes = await handler(
      new Request('http://localhost:3000/api/users/alicedemo/posts?limit=5&cursor=abc'),
      { params: Promise.resolve({ username: 'alicedemo' }) },
    );
    expect(okRes.status).toBe(200);
    expect(list).toHaveBeenCalledWith('alicedemo', AUTHOR_ID, { limit: 5, cursor: 'abc' });

    const badLimitRes = await handler(
      new Request('http://localhost:3000/api/users/alicedemo/posts?limit=99'),
      { params: Promise.resolve({ username: 'alicedemo' }) },
    );
    expect(badLimitRes.status).toBe(400);
  });
});
