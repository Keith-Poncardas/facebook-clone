import { describe, expect, it } from 'vitest';
import {
  AppError,
  decodeTimestampCursor,
  encodeTimestampCursor,
  friendRequestsQuerySchema,
  socialTargetUserSchema,
  viewerRelationshipSchema,
} from '../index.js';
import { RATE_LIMIT_POLICIES } from '../server/index.js';

const SAMPLE_UUID = '0195a000-0000-7000-8000-000000000001';

describe('keyset timestamp cursor codec', () => {
  it('round-trips Date and ISO timestamp + UUID payloads cleanly', () => {
    const timestamp = new Date('2026-12-02T05:10:00.123Z');
    const encoded = encodeTimestampCursor({ timestamp, id: SAMPLE_UUID });

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeTimestampCursor(encoded);
    expect(decoded.id).toBe(SAMPLE_UUID);
    expect(decoded.timestamp.toISOString()).toBe('2026-12-02T05:10:00.123Z');
  });

  it('rejects malformed, empty, or tampered cursors with AppError 400', () => {
    const badCursors = [
      '',
      '   ',
      'not-base64!!!',
      Buffer.from('not-json').toString('base64url'),
      Buffer.from(JSON.stringify({ t: 'not-a-date', i: SAMPLE_UUID })).toString('base64url'),
      Buffer.from(
        JSON.stringify({ t: '2026-12-02T05:10:00.000Z', i: 'not-a-uuid' }),
      ).toString('base64url'),
    ];

    for (const bad of badCursors) {
      let caught: unknown;
      try {
        decodeTimestampCursor(bad);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AppError);
      expect((caught as AppError).statusCode).toBe(400);
    }
  });
});

describe('social Zod schemas and rate-limit policies', () => {
  it('validates targetUserId and friendRequestsQuerySchema defaults', () => {
    expect(socialTargetUserSchema.parse({ targetUserId: SAMPLE_UUID })).toEqual({
      targetUserId: SAMPLE_UUID,
    });
    expect(socialTargetUserSchema.safeParse({ targetUserId: 'bad-id' }).success).toBe(false);

    expect(friendRequestsQuerySchema.parse({})).toEqual({
      direction: 'incoming',
      limit: 20,
    });
    expect(
      friendRequestsQuerySchema.parse({ direction: 'outgoing', limit: '10', cursor: 'abc' }),
    ).toEqual({
      direction: 'outgoing',
      limit: 10,
      cursor: 'abc',
    });
    expect(friendRequestsQuerySchema.safeParse({ direction: 'all' }).success).toBe(false);
  });

  it('validates viewerRelationshipSchema and exposes followsToggle policy', () => {
    expect(
      viewerRelationshipSchema.parse({
        targetUserId: SAMPLE_UUID,
        friendshipStatus: 'FRIENDS',
        isFollowing: false,
        isFollowedBy: true,
      }),
    ).toMatchObject({ friendshipStatus: 'FRIENDS', isFollowing: false, isFollowedBy: true });

    expect(RATE_LIMIT_POLICIES.friendRequests).toMatchObject({
      scope: 'friend:requests',
      limit: 30,
      windowSeconds: 3600,
    });
    expect(RATE_LIMIT_POLICIES.followsToggle).toMatchObject({
      scope: 'follows:toggle',
      limit: 60,
      windowSeconds: 600,
    });
  });
});
