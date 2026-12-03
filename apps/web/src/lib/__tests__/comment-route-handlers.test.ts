import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '../auth-guards';
import {
  createCreateCommentRouteHandler,
  createDeleteCommentRouteHandler,
  createEditCommentRouteHandler,
  createLikeCommentRouteHandler,
  createListPostCommentsRouteHandler,
  createToggleRepliesDisabledRouteHandler,
  createUnlikeCommentRouteHandler,
} from '../comment-route-handlers';
import { type CommentNodeDto } from '../comment-types';

const POST_ID = '0195a000-0000-7000-8000-000000000010';
const COMMENT_ID = '0195a000-0000-7000-8000-000000000020';

const MOCK_SESSION: ActiveSession = {
  session: {
    id: '0195a000-0000-7000-8000-000000000099',
    userId: '0195a000-0000-7000-8000-000000000001',
    createdAt: new Date('2026-12-02T08:00:00.000Z'),
    expiresAt: new Date('2026-12-09T08:00:00.000Z'),
  },
  user: {
    id: '0195a000-0000-7000-8000-000000000001',
    name: 'Alice',
    username: 'alice',
    email: 'alice@example.com',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

const SAMPLE_COMMENT: CommentNodeDto = {
  id: COMMENT_ID,
  postId: POST_ID,
  parentCommentId: null,
  rootCommentId: null,
  depth: 1,
  author: {
    id: MOCK_SESSION.user.id,
    name: 'Alice',
    username: 'alice',
    image: null,
  },
  content: 'Nice post!',
  isDeleted: false,
  repliesDisabled: false,
  effectiveRepliesDisabled: false,
  isReplyLockedForViewer: false,
  likesCount: 0,
  viewerHasLiked: false,
  canEdit: true,
  canDelete: true,
  canToggleRepliesDisabled: true,
  editedAt: null,
  deletedAt: null,
  createdAt: '2026-12-02T08:05:00.000Z',
  replies: [],
};

function makeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe('comment route handlers', () => {
  it('GET /api/posts/[id]/comments allows unauthenticated reads and validates query bounds', async () => {
    const list = vi.fn().mockResolvedValue({
      items: [SAMPLE_COMMENT],
      nextCursor: null,
      totalCommentsCount: 1,
    });
    const GET = createListPostCommentsRouteHandler({
      readSession: vi.fn().mockResolvedValue(null),
      list,
    });

    const okRes = await GET(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments?limit=15`),
      makeContext(POST_ID),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(list).toHaveBeenCalledWith(POST_ID, null, { cursor: undefined, limit: 15 });

    const badRes = await GET(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments?limit=99`),
      makeContext(POST_ID),
    );
    expect(badRes.status).toBe(400);
  });

  it('POST /api/posts/[id]/comments enforces CSRF, auth, Zod validation, 201 Created, and 429 headers', async () => {
    const create = vi.fn().mockResolvedValue({ comment: SAMPLE_COMMENT, postCommentsCount: 1 });
    const POST = createCreateCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      create,
    });

    const createdRes = await POST(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '  Nice post!  ' }),
      }),
      makeContext(POST_ID),
    );
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get('cache-control')).toBe('no-store');
    expect(create).toHaveBeenCalledWith(MOCK_SESSION.user.id, POST_ID, {
      content: 'Nice post!',
      parentCommentId: null,
    });

    const emptyRes = await POST(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '   ' }),
      }),
      makeContext(POST_ID),
    );
    expect(emptyRes.status).toBe(400);

    const rateLimitedPOST = createCreateCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      create: vi.fn().mockRejectedValue(
        AppError.rateLimited(42, { 'Retry-After': '42', 'X-RateLimit-Limit': '40' }),
      ),
    });
    const rlRes = await rateLimitedPOST(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'spam' }),
      }),
      makeContext(POST_ID),
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('retry-after')).toBe('42');

    const csrfBlockedPOST = createCreateCommentRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Invalid origin.');
      },
      requireSession: vi.fn(),
      create: vi.fn(),
    });
    const csrfRes = await csrfBlockedPOST(
      new Request(`http://localhost:3000/api/posts/${POST_ID}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content: 'csrf' }),
      }),
      makeContext(POST_ID),
    );
    expect(csrfRes.status).toBe(403);
  });

  it('PATCH /api/comments/[id] and PATCH /api/comments/[id]/replies-disabled validate payloads and return 200/403', async () => {
    const edit = vi.fn().mockResolvedValue({
      comment: { ...SAMPLE_COMMENT, content: 'Updated', editedAt: '2026-12-02T08:10:00.000Z' },
    });
    const PATCH = createEditCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      edit,
    });

    const editRes = await PATCH(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Updated' }),
      }),
      makeContext(COMMENT_ID),
    );
    expect(editRes.status).toBe(200);
    expect(editRes.headers.get('cache-control')).toBe('no-store');

    const toggle = vi.fn().mockResolvedValue({
      comment: { ...SAMPLE_COMMENT, repliesDisabled: true, effectiveRepliesDisabled: true },
    });
    const PATCH_LOCK = createToggleRepliesDisabledRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      toggle,
    });

    const lockRes = await PATCH_LOCK(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}/replies-disabled`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repliesDisabled: true }),
      }),
      makeContext(COMMENT_ID),
    );
    expect(lockRes.status).toBe(200);
    expect(toggle).toHaveBeenCalledWith(MOCK_SESSION.user.id, COMMENT_ID, true);

    const invalidLockRes = await PATCH_LOCK(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}/replies-disabled`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repliesDisabled: 'yes' }),
      }),
      makeContext(COMMENT_ID),
    );
    expect(invalidLockRes.status).toBe(400);
  });

  it('DELETE /api/comments/[id] and POST/DELETE /api/comments/[id]/like return typed payloads and enforce auth', async () => {
    const DELETE = createDeleteCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      remove: vi.fn().mockResolvedValue({
        mode: 'HARD_DELETED',
        commentId: COMMENT_ID,
        prunedAncestorIds: [],
        postCommentsCount: 0,
      }),
    });

    const delRes = await DELETE(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}`, { method: 'DELETE' }),
      makeContext(COMMENT_ID),
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({
      mode: 'HARD_DELETED',
      commentId: COMMENT_ID,
      prunedAncestorIds: [],
      postCommentsCount: 0,
    });

    const POST_LIKE = createLikeCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockResolvedValue(MOCK_SESSION),
      mutate: vi.fn().mockResolvedValue({ commentId: COMMENT_ID, liked: true, likesCount: 1 }),
    });
    const likeRes = await POST_LIKE(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}/like`, { method: 'POST' }),
      makeContext(COMMENT_ID),
    );
    expect(likeRes.status).toBe(200);
    expect(await likeRes.json()).toEqual({ commentId: COMMENT_ID, liked: true, likesCount: 1 });

    const DELETE_LIKE = createUnlikeCommentRouteHandler({
      assertOrigin: vi.fn(),
      requireSession: vi.fn().mockRejectedValue(AppError.unauthorized('Sign in required.')),
      mutate: vi.fn(),
    });
    const unauthRes = await DELETE_LIKE(
      new Request(`http://localhost:3000/api/comments/${COMMENT_ID}/like`, { method: 'DELETE' }),
      makeContext(COMMENT_ID),
    );
    expect(unauthRes.status).toBe(401);
  });
});
