import { describe, expect, it } from 'vitest';
import {
  createOriginalPostSchema,
  editPostSchema,
  feedQuerySchema,
  LIMITS,
  profilePostsQuerySchema,
  sharePostBodySchema,
} from '../index.js';

const UUID_1 = '0195a000-0000-7000-8000-000000000001';
const UUID_2 = '0195a000-0000-7000-8000-000000000002';
const UUID_3 = '0195a000-0000-7000-8000-000000000003';
const UUID_4 = '0195a000-0000-7000-8000-000000000004';
const UUID_5 = '0195a000-0000-7000-8000-000000000005';

describe('post Zod schemas (P3-S2)', () => {
  it('accepts valid text-only, image-only, and combined original posts with PUBLIC default', () => {
    expect(createOriginalPostSchema.parse({ content: '  Hello world  ' })).toEqual({
      content: 'Hello world',
      visibility: 'PUBLIC',
      mediaAssetIds: [],
    });

    expect(
      createOriginalPostSchema.parse({
        visibility: 'FRIENDS',
        mediaAssetIds: [UUID_1, UUID_2],
      }),
    ).toEqual({
      visibility: 'FRIENDS',
      mediaAssetIds: [UUID_1, UUID_2],
    });

    expect(
      createOriginalPostSchema.parse({
        content: 'a'.repeat(LIMITS.POST_CONTENT_MAX_LENGTH),
        visibility: 'ONLY_ME',
        mediaAssetIds: [UUID_1, UUID_2, UUID_3, UUID_4],
      }),
    ).toMatchObject({
      visibility: 'ONLY_ME',
      mediaAssetIds: [UUID_1, UUID_2, UUID_3, UUID_4],
    });
  });

  it('rejects empty posts, oversized content, >4 images, duplicate media IDs, and extra fields', () => {
    expect(createOriginalPostSchema.safeParse({ content: '   ', mediaAssetIds: [] }).success).toBe(
      false,
    );
    expect(createOriginalPostSchema.safeParse({ content: null }).success).toBe(false);
    expect(
      createOriginalPostSchema.safeParse({
        content: 'a'.repeat(LIMITS.POST_CONTENT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      createOriginalPostSchema.safeParse({
        mediaAssetIds: [UUID_1, UUID_2, UUID_3, UUID_4, UUID_5],
      }).success,
    ).toBe(false);
    expect(
      createOriginalPostSchema.safeParse({
        mediaAssetIds: [UUID_1, UUID_1],
      }).success,
    ).toBe(false);
    expect(
      createOriginalPostSchema.safeParse({
        content: 'Hello',
        sharedPostId: UUID_1,
      }).success,
    ).toBe(false);
  });

  it('validates editPostSchema partial updates and rejects empty payloads', () => {
    expect(editPostSchema.safeParse({}).success).toBe(false);
    expect(editPostSchema.parse({ visibility: 'ONLY_ME' })).toEqual({ visibility: 'ONLY_ME' });
    expect(editPostSchema.parse({ content: 'Updated', mediaAssetIds: [] })).toEqual({
      content: 'Updated',
      mediaAssetIds: [],
    });
    expect(editPostSchema.safeParse({ mediaAssetIds: [UUID_1, UUID_1] }).success).toBe(false);
  });

  it('validates profilePostsQuerySchema defaults and bounds', () => {
    expect(profilePostsQuerySchema.parse({})).toEqual({ limit: 10 });
    expect(profilePostsQuerySchema.parse({ limit: '25', cursor: 'abc123' })).toEqual({
      limit: 25,
      cursor: 'abc123',
    });
    expect(profilePostsQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(profilePostsQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
  });

  it('validates feedQuerySchema defaults and bounds (P3-S3)', () => {
    expect(feedQuerySchema.parse({})).toEqual({ limit: LIMITS.DEFAULT_PAGE_SIZE });
    expect(feedQuerySchema.parse({ limit: '15', cursor: 'cursor_tok' })).toEqual({
      limit: 15,
      cursor: 'cursor_tok',
    });
    expect(feedQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(feedQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(feedQuerySchema.safeParse({ cursor: '' }).success).toBe(false);
  });

  it('validates sharePostBodySchema commentary, visibility, and strict key rejection (P3-S3)', () => {
    expect(sharePostBodySchema.parse({})).toEqual({ visibility: 'PUBLIC' });
    expect(sharePostBodySchema.parse({ content: '  Great post!  ', visibility: 'FRIENDS' })).toEqual({
      content: 'Great post!',
      visibility: 'FRIENDS',
    });
    expect(sharePostBodySchema.parse({ content: null, visibility: 'ONLY_ME' })).toEqual({
      content: null,
      visibility: 'ONLY_ME',
    });
    expect(
      sharePostBodySchema.safeParse({
        content: 'a'.repeat(LIMITS.POST_CONTENT_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      sharePostBodySchema.safeParse({
        content: 'Valid',
        mediaAssetIds: [UUID_1],
      }).success,
    ).toBe(false);
  });
});
