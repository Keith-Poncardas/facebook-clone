import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import {
  createDiscoverPeopleGetHandler,
  createSearchGetHandler,
} from '@/lib/search-route-handlers';
import {
  escapeLikePattern,
  normalizeUsernameSearchTerm,
  parseSearchTab,
} from '@/lib/search-types';

const mockSession: ActiveSession = {
  session: {
    id: '0195b6c1-0000-7000-8000-000000000001',
    userId: '0195b6c1-0000-7000-8000-000000000010',
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3_600_000),
  },
  user: {
    id: '0195b6c1-0000-7000-8000-000000000010',
    name: 'Viewer One',
    email: 'viewer@example.com',
    username: 'viewer_one',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

describe('search-types helpers', () => {
  it('escapes PostgreSQL LIKE metacharacters safely', () => {
    expect(escapeLikePattern('100%_test\\path')).toBe('100\\%\\_test\\\\path');
    expect(escapeLikePattern('alice')).toBe('alice');
  });

  it('normalizes leading @ for username queries and parses tabs safely', () => {
    expect(normalizeUsernameSearchTerm('@alice')).toBe('alice');
    expect(normalizeUsernameSearchTerm('  @bob_99  ')).toBe('bob_99');
    expect(normalizeUsernameSearchTerm('@')).toBe('@');
    expect(parseSearchTab('posts')).toBe('posts');
    expect(parseSearchTab('users')).toBe('users');
    expect(parseSearchTab('anything-else')).toBe('users');
    expect(parseSearchTab(undefined)).toBe('users');
  });
});

describe('GET /api/search route handler', () => {
  it('returns 401 when unauthenticated', async () => {
    const GET = createSearchGetHandler({
      requireSession: vi.fn(async () => {
        throw AppError.unauthorized('Authentication required.');
      }),
    });

    const response = await GET(new Request('http://localhost:3000/api/search?q=alice'));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 400 for empty, oversized, invalid tab, or invalid limit queries', async () => {
    const GET = createSearchGetHandler({
      requireSession: vi.fn(async () => mockSession),
      enforceRateLimit: vi.fn(async () => {}),
    });

    const emptyRes = await GET(new Request('http://localhost:3000/api/search?q=%20%20'));
    expect(emptyRes.status).toBe(400);

    const longRes = await GET(
      new Request(`http://localhost:3000/api/search?q=${'x'.repeat(101)}`),
    );
    expect(longRes.status).toBe(400);

    const badTabRes = await GET(
      new Request('http://localhost:3000/api/search?q=alice&tab=messages'),
    );
    expect(badTabRes.status).toBe(400);

    const badLimitRes = await GET(
      new Request('http://localhost:3000/api/search?q=alice&limit=999'),
    );
    expect(badLimitRes.status).toBe(400);
  });

  it('returns 429 with Retry-After when rate-limited', async () => {
    const GET = createSearchGetHandler({
      requireSession: vi.fn(async () => mockSession),
      enforceRateLimit: vi.fn(async () => {
        throw AppError.rateLimited(42, { 'X-RateLimit-Remaining': '0' });
      }),
    });

    const response = await GET(new Request('http://localhost:3000/api/search?q=alice'));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('dispatches users tab by default and posts tab when requested with Cache-Control: no-store', async () => {
    const searchUsersFn = vi.fn(async () => ({
      tab: 'users' as const,
      query: 'alice',
      items: [
        {
          user: {
            id: '0195b6c1-0000-7000-8000-000000000020',
            name: 'Alice Wonder',
            username: 'alice',
            image: null,
            bio: 'Builder',
            createdAt: '2026-12-01T00:00:00.000Z',
          },
          relationship: {
            targetUserId: '0195b6c1-0000-7000-8000-000000000020',
            friendshipStatus: 'NONE' as const,
            isFollowing: false,
            isFollowedBy: false,
          },
        },
      ],
      nextCursor: null,
    }));

    const searchPostsFn = vi.fn(async () => ({
      tab: 'posts' as const,
      query: 'launch',
      items: [],
      nextCursor: null,
    }));

    const GET = createSearchGetHandler({
      requireSession: vi.fn(async () => mockSession),
      enforceRateLimit: vi.fn(async () => {}),
      searchUsersFn,
      searchPostsFn,
    });

    const usersRes = await GET(
      new Request('http://localhost:3000/api/search?q=%20alice%20&limit=10'),
    );
    expect(usersRes.status).toBe(200);
    expect(usersRes.headers.get('cache-control')).toBe('no-store');
    const usersBody = await usersRes.json();
    expect(usersBody.tab).toBe('users');
    expect(usersBody.items[0].user.username).toBe('alice');
    expect('email' in usersBody.items[0].user).toBe(false);
    expect(searchUsersFn).toHaveBeenCalledWith(mockSession.user.id, {
      q: 'alice',
      cursor: undefined,
      limit: 10,
    });

    const postsRes = await GET(
      new Request('http://localhost:3000/api/search?q=launch&tab=posts&limit=5'),
    );
    expect(postsRes.status).toBe(200);
    expect(postsRes.headers.get('cache-control')).toBe('no-store');
    expect(searchPostsFn).toHaveBeenCalledWith(mockSession.user.id, {
      q: 'launch',
      cursor: undefined,
      limit: 5,
    });
  });
});

describe('GET /api/discover/people route handler', () => {
  it('returns 401 when unauthenticated', async () => {
    const GET = createDiscoverPeopleGetHandler({
      requireSession: vi.fn(async () => {
        throw AppError.unauthorized('Authentication required.');
      }),
    });

    const response = await GET(new Request('http://localhost:3000/api/discover/people'));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns 400 on invalid limit and 200 with Cache-Control: no-store on valid request', async () => {
    const listDiscoverFn = vi.fn(async () => ({
      items: [],
      nextCursor: null,
    }));

    const GET = createDiscoverPeopleGetHandler({
      requireSession: vi.fn(async () => mockSession),
      listDiscoverFn,
    });

    const badRes = await GET(new Request('http://localhost:3000/api/discover/people?limit=100'));
    expect(badRes.status).toBe(400);

    const okRes = await GET(new Request('http://localhost:3000/api/discover/people?limit=5'));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('cache-control')).toBe('no-store');
    expect(listDiscoverFn).toHaveBeenCalledWith(mockSession.user.id, {
      cursor: undefined,
      limit: 5,
    });
  });
});
