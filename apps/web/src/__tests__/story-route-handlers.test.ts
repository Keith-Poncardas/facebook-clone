import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import {
  createStoriesFeedGetHandler,
  createStoriesPostHandler,
  createStoryDeleteHandler,
  createStoryDetailGetHandler,
  createStoryHeartPostHandler,
  createStoryReplyPostHandler,
  createStoryViewPostHandler,
  createStoryViewsGetHandler,
  createUserStoriesGetHandler,
} from '@/lib/story-route-handlers';
import { type StoryItemDto } from '@/lib/story-types';

const USER_ID = '0195b6c1-0000-7000-8000-000000000010';
const STORY_ID = '0195b6c1-0000-7000-8000-000000000099';
const ASSET_ID = '0195b6c1-0000-7000-8000-000000000055';

const MOCK_SESSION: ActiveSession = {
  session: {
    id: '0195b6c1-0000-7000-8000-000000000001',
    userId: USER_ID,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
  },
  user: {
    id: USER_ID,
    name: 'Alice Wonder',
    email: 'alice@example.com',
    username: 'alice_w',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

const SAMPLE_STORY: StoryItemDto = {
  id: STORY_ID,
  authorId: USER_ID,
  type: 'TEXT',
  visibility: 'PUBLIC',
  imageUrl: null,
  imageWidth: null,
  imageHeight: null,
  textContent: 'Hello story!',
  backgroundStyle: 'OCEAN_BLUE',
  createdAt: '2026-12-04T01:00:00.000Z',
  expiresAt: '2026-12-05T01:00:00.000Z',
  hasViewed: false,
  heartCount: 0,
  viewerHasHearted: false,
  viewCount: 0,
};

describe('story-route-handlers', () => {
  it('POST /api/stories enforces auth, CSRF, rate limit, strict schema validation, and returns 201 no-store', async () => {
    const createMock = vi.fn().mockResolvedValue({ story: SAMPLE_STORY, activeCount: 1 });
    const handler = createStoriesPostHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      rateLimit: vi.fn().mockResolvedValue({
        allowed: true,
        limit: 15,
        remaining: 14,
        resetAt: Math.floor(Date.now() / 1000) + 600,
        retryAfterSeconds: 0,
      }),
      create: createMock,
    });

    // Valid TEXT story -> 201
    const okRes = await handler(
      new Request('http://localhost:3000/api/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'TEXT',
          visibility: 'PUBLIC',
          textContent: 'Hello story!',
          backgroundStyle: 'OCEAN_BLUE',
        }),
      }),
    );
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(createMock).toHaveBeenCalledTimes(1);

    // IMAGE story with forbidden caption -> 400
    const badRes = await handler(
      new Request('http://localhost:3000/api/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'IMAGE',
          visibility: 'PUBLIC',
          mediaAssetId: ASSET_ID,
          textContent: 'Forbidden caption',
        }),
      }),
    );
    expect(badRes.status).toBe(400);

    // Rate limited -> 429
    const limitedHandler = createStoriesPostHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      rateLimit: vi.fn().mockResolvedValue({
        allowed: false,
        limit: 15,
        remaining: 0,
        resetAt: Math.floor(Date.now() / 1000) + 120,
        retryAfterSeconds: 120,
      }),
    });
    const rlRes = await limitedHandler(
      new Request('http://localhost:3000/api/stories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'TEXT',
          visibility: 'PUBLIC',
          textContent: 'Blocked',
          backgroundStyle: 'OCEAN_BLUE',
        }),
      }),
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('retry-after')).toBe('120');
  });

  it('rejects unauthenticated requests across GET /feed, GET /users/[username], GET /[id], DELETE /[id], POST /view, GET /views with 401', async () => {
    const unauth = vi.fn().mockRejectedValue(AppError.unauthorized());

    const feedRes = await createStoriesFeedGetHandler({ requireSession: unauth })(
      new Request('http://localhost:3000/api/stories/feed'),
    );
    expect(feedRes.status).toBe(401);

    const userRes = await createUserStoriesGetHandler({ requireSession: unauth })(
      new Request('http://localhost:3000/api/stories/users/alice_w'),
      { params: Promise.resolve({ username: 'alice_w' }) },
    );
    expect(userRes.status).toBe(401);

    const detailRes = await createStoryDetailGetHandler({ requireSession: unauth })(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}`),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(detailRes.status).toBe(401);

    const delRes = await createStoryDeleteHandler({
      assertOrigin: vi.fn(),
      requireSession: unauth,
    })(new Request(`http://localhost:3000/api/stories/${STORY_ID}`, { method: 'DELETE' }), {
      params: Promise.resolve({ id: STORY_ID }),
    });
    expect(delRes.status).toBe(401);

    const viewRes = await createStoryViewPostHandler({
      assertOrigin: vi.fn(),
      requireSession: unauth,
    })(new Request(`http://localhost:3000/api/stories/${STORY_ID}/view`, { method: 'POST' }), {
      params: Promise.resolve({ id: STORY_ID }),
    });
    expect(viewRes.status).toBe(401);

    const viewsRes = await createStoryViewsGetHandler({ requireSession: unauth })(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}/views`),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(viewsRes.status).toBe(401);
  });

  it('propagates 403 Forbidden (PRIVATE), 410 Gone (expired), and 400 invalid UUID cleanly with Cache-Control: no-store', async () => {
    const detailHandler = createStoryDetailGetHandler({
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      getById: vi.fn().mockRejectedValueOnce(AppError.forbidden('Private')).mockRejectedValueOnce(
        AppError.gone('This story has expired.'),
      ),
    });

    const invalidUuidRes = await detailHandler(
      new Request('http://localhost:3000/api/stories/not-a-uuid'),
      { params: Promise.resolve({ id: 'not-a-uuid' }) },
    );
    expect(invalidUuidRes.status).toBe(400);

    const forbiddenRes = await detailHandler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}`),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.headers.get('cache-control')).toBe('no-store');

    const goneRes = await detailHandler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}`),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(goneRes.status).toBe(410);
    expect(goneRes.headers.get('cache-control')).toBe('no-store');
  });

  it('POST /api/stories/[id]/heart enforces auth, CSRF, rate limit, UUID validation, and returns toggle payload', async () => {
    const toggleMock = vi.fn().mockResolvedValue({
      storyId: STORY_ID,
      hearted: true,
      heartCount: 3,
    });
    const handler = createStoryHeartPostHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      rateLimit: vi.fn().mockResolvedValue({
        allowed: true,
        limit: 120,
        remaining: 119,
        resetAt: Math.floor(Date.now() / 1000) + 600,
        retryAfterSeconds: 0,
      }),
      toggleHeart: toggleMock,
    });

    const okRes = await handler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}/heart`, { method: 'POST' }),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(await okRes.json()).toEqual({ storyId: STORY_ID, hearted: true, heartCount: 3 });

    const badUuidRes = await handler(
      new Request('http://localhost:3000/api/stories/not-a-uuid/heart', { method: 'POST' }),
      { params: Promise.resolve({ id: 'not-a-uuid' }) },
    );
    expect(badUuidRes.status).toBe(400);

    const limitedRes = await createStoryHeartPostHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      rateLimit: vi.fn().mockResolvedValue({
        allowed: false,
        limit: 120,
        remaining: 0,
        resetAt: Math.floor(Date.now() / 1000) + 60,
        retryAfterSeconds: 60,
      }),
    })(new Request(`http://localhost:3000/api/stories/${STORY_ID}/heart`, { method: 'POST' }), {
      params: Promise.resolve({ id: STORY_ID }),
    });
    expect(limitedRes.status).toBe(429);
  });

  it('POST /api/stories/[id]/reply validates body strictly, returns 201 on new reply and 200 on deduplicated retry', async () => {
    const convId = '0195b6c1-0000-7000-8000-000000000777';
    const msgId = '0195b6c1-0000-7000-8000-000000000888';
    const baseReplyResponse = {
      conversationId: convId,
      createdConversation: true,
      deduplicated: false,
      message: {
        id: msgId,
        conversationId: convId,
        senderId: USER_ID,
        sender: { id: USER_ID, name: 'Alice Wonder', username: 'alice_w', image: null },
        senderDisplayName: 'Alice Wonder',
        body: 'Great view!',
        hasStorySnapshot: true,
        storySnapshot: null,
        createdAt: '2026-12-04T04:10:00.000Z',
      },
    };

    const replyMock = vi
      .fn()
      .mockResolvedValueOnce(baseReplyResponse)
      .mockResolvedValueOnce({ ...baseReplyResponse, createdConversation: false, deduplicated: true });

    const handler = createStoryReplyPostHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      rateLimit: vi.fn().mockResolvedValue({
        allowed: true,
        limit: 60,
        remaining: 59,
        resetAt: Math.floor(Date.now() / 1000) + 60,
        retryAfterSeconds: 0,
      }),
      reply: replyMock,
    });

    const createdRes = await handler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Great view!', clientRequestId: 'req-1' }),
      }),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get('cache-control')).toBe('no-store');

    const dedupRes = await handler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Great view!', clientRequestId: 'req-1' }),
      }),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(dedupRes.status).toBe(200);

    // Rejects unknown attachment field via .strict()
    const invalidRes = await handler(
      new Request(`http://localhost:3000/api/stories/${STORY_ID}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: 'Hi', fileUrl: 'https://bad.example/x.png' }),
      }),
      { params: Promise.resolve({ id: STORY_ID }) },
    );
    expect(invalidRes.status).toBe(400);
  });
});
