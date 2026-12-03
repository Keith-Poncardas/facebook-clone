import { describe, expect, it } from 'vitest';
import {
  createCommentSchema,
  editCommentSchema,
  LIMITS,
  listCommentsQuerySchema,
  toggleRepliesDisabledSchema,
} from '../index.js';
import { RATE_LIMIT_POLICIES } from '../server/rate-limiter.js';

const VALID_UUID = '0195a000-0000-7000-8000-000000000001';

describe('comment validation schemas and rate-limit policies', () => {
  it('validates createCommentSchema with trimmed text up to 2,000 chars and optional parentCommentId', () => {
    expect(createCommentSchema.parse({ content: '  Hello world!  ' })).toEqual({
      content: 'Hello world!',
    });

    expect(
      createCommentSchema.parse({
        content: 'Nested reply',
        parentCommentId: VALID_UUID,
      }),
    ).toEqual({
      content: 'Nested reply',
      parentCommentId: VALID_UUID,
    });

    expect(
      createCommentSchema.parse({
        content: 'a'.repeat(LIMITS.COMMENT_CONTENT_MAX_LENGTH),
        parentCommentId: null,
      }).content,
    ).toHaveLength(LIMITS.COMMENT_CONTENT_MAX_LENGTH);

    expect(createCommentSchema.safeParse({ content: '   ' }).success).toBe(false);
    expect(
      createCommentSchema.safeParse({
        content: 'a'.repeat(LIMITS.COMMENT_CONTENT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      createCommentSchema.safeParse({
        content: 'valid',
        parentCommentId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });

  it('validates editCommentSchema and toggleRepliesDisabledSchema', () => {
    expect(editCommentSchema.parse({ content: '  Updated text ' })).toEqual({
      content: 'Updated text',
    });
    expect(editCommentSchema.safeParse({ content: '' }).success).toBe(false);
    expect(
      editCommentSchema.safeParse({
        content: 'x'.repeat(LIMITS.COMMENT_CONTENT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);

    expect(toggleRepliesDisabledSchema.parse({ repliesDisabled: true })).toEqual({
      repliesDisabled: true,
    });
    expect(toggleRepliesDisabledSchema.parse({ repliesDisabled: false })).toEqual({
      repliesDisabled: false,
    });
    expect(toggleRepliesDisabledSchema.safeParse({ repliesDisabled: 'true' }).success).toBe(false);
  });

  it('validates listCommentsQuerySchema pagination defaults and bounds', () => {
    expect(listCommentsQuerySchema.parse({})).toEqual({
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    });
    expect(listCommentsQuerySchema.parse({ cursor: 'opaque-cursor', limit: '35' })).toEqual({
      cursor: 'opaque-cursor',
      limit: 35,
    });
    expect(listCommentsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(listCommentsQuerySchema.safeParse({ limit: '51' }).success).toBe(false);
  });

  it('defines commentsCreate and commentLikesToggle fail-open rate-limit policies', () => {
    expect(RATE_LIMIT_POLICIES.commentsCreate).toEqual({
      scope: 'comments:create',
      limit: 40,
      windowSeconds: 600,
      failureMode: 'open',
    });
    expect(RATE_LIMIT_POLICIES.commentLikesToggle).toEqual({
      scope: 'comments:likes',
      limit: 120,
      windowSeconds: 600,
      failureMode: 'open',
    });
  });
});
