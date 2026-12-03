import { describe, expect, it } from 'vitest';
import {
  AppError,
  decodeRankedUserCursor,
  decodeTimestampCursor,
  discoverPeopleQuerySchema,
  encodeRankedUserCursor,
  encodeTimestampCursor,
  LIMITS,
  searchQuerySchema,
} from '../index.js';
import { RATE_LIMIT_POLICIES } from '../server/rate-limiter.js';

describe('search & discovery shared contracts', () => {
  it('validates searchQuerySchema defaults, trimming, tabs, and bounds', () => {
    const parsed = searchQuerySchema.parse({ q: '  alice  ' });
    expect(parsed).toEqual({
      q: 'alice',
      tab: 'users',
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    });

    const postsParsed = searchQuerySchema.parse({
      q: 'hello',
      tab: 'posts',
      limit: '15',
      cursor: 'abc123',
    });
    expect(postsParsed).toEqual({
      q: 'hello',
      tab: 'posts',
      limit: 15,
      cursor: 'abc123',
    });

    expect(searchQuerySchema.safeParse({ q: '   ' }).success).toBe(false);
    expect(
      searchQuerySchema.safeParse({ q: 'a'.repeat(LIMITS.SEARCH_QUERY_MAX_LENGTH + 1) }).success,
    ).toBe(false);
    expect(searchQuerySchema.safeParse({ q: 'alice', tab: 'comments' }).success).toBe(false);
    expect(searchQuerySchema.safeParse({ q: 'alice', limit: 0 }).success).toBe(false);
    expect(
      searchQuerySchema.safeParse({ q: 'alice', limit: LIMITS.MAX_PAGE_SIZE + 1 }).success,
    ).toBe(false);
  });

  it('validates discoverPeopleQuerySchema defaults and limit bounds', () => {
    expect(discoverPeopleQuerySchema.parse({})).toEqual({
      limit: LIMITS.DEFAULT_PAGE_SIZE,
    });
    expect(discoverPeopleQuerySchema.parse({ limit: '5', cursor: 'opaque' })).toEqual({
      limit: 5,
      cursor: 'opaque',
    });
    expect(discoverPeopleQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(discoverPeopleQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('round-trips ranked user cursors with microsecond precision and rejects cross-type or tampered cursors', () => {
    const id = '0195b6c1-0000-7000-8000-000000000099';
    const timestampIso = '2026-12-02T07:15:30.123456Z';

    const rankedCursor = encodeRankedUserCursor({
      rank: 1,
      timestamp: timestampIso,
      id,
    });
    const decoded = decodeRankedUserCursor(rankedCursor);
    expect(decoded.rank).toBe(1);
    expect(decoded.timestampIso).toBe(timestampIso);
    expect(decoded.id).toBe(id);

    // Cross-type rejection: timestamp cursor rejected by ranked decoder, and vice versa
    const tsCursor = encodeTimestampCursor({ timestamp: timestampIso, id });
    expect(() => decodeRankedUserCursor(tsCursor)).toThrow(AppError);
    expect(() => decodeTimestampCursor(rankedCursor)).toThrow(AppError);

    // Malformed / invalid rank rejection
    expect(() => decodeRankedUserCursor('not-valid-base64!!!')).toThrow(AppError);
    expect(() => decodeRankedUserCursor('')).toThrow(AppError);
    expect(() =>
      encodeRankedUserCursor({
        rank: 3 as unknown as 0,
        timestamp: timestampIso,
        id,
      }),
    ).toThrow(AppError);
  });

  it('defines open-mode RATE_LIMIT_POLICIES.search', () => {
    expect(RATE_LIMIT_POLICIES.search).toEqual({
      scope: 'search',
      limit: 60,
      windowSeconds: 60,
      failureMode: 'open',
    });
  });
});
