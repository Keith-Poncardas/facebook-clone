import { getDb } from '@repo/db';
import { AppError, discoverPeopleQuerySchema, searchQuerySchema } from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import {
  enforceSearchRateLimit,
  listDiscoverPeople,
  type ListDiscoverPeopleOptions,
  type SearchPostsOptions,
  searchPublicPosts,
  searchUsers,
  type SearchUsersOptions,
} from './search';
import {
  type DiscoverPeopleResponse,
  type SearchPostsResponse,
  type SearchUsersResponse,
} from './search-types';

function mapZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
    message: issue.message,
  }));
}

function noStoreJson<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function extractQueryParams(url: string): Record<string, string> {
  const { searchParams } = new URL(url);
  const raw: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    raw[key] = value;
  }
  return raw;
}

export interface SearchRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  enforceRateLimit?: (viewerId: string) => Promise<void>;
  searchUsersFn?: (viewerId: string, options: SearchUsersOptions) => Promise<SearchUsersResponse>;
  searchPostsFn?: (viewerId: string, options: SearchPostsOptions) => Promise<SearchPostsResponse>;
}

export function createSearchGetHandler(deps: SearchRouteDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const checkLimit =
    deps.enforceRateLimit ??
    ((viewerId) => enforceSearchRateLimit({ redis: getRedisClient() }, viewerId));
  const runUserSearch =
    deps.searchUsersFn ?? ((viewerId, options) => searchUsers({ db: getDb() }, viewerId, options));
  const runPostSearch =
    deps.searchPostsFn ??
    ((viewerId, options) => searchPublicPosts({ db: getDb() }, viewerId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      await checkLimit(active.user.id);

      const rawParams = extractQueryParams(request.url);
      const parsed = searchQuerySchema.safeParse(rawParams);
      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid search parameters.');
      }

      const { q, tab, cursor, limit } = parsed.data;
      if (tab === 'posts') {
        const result = await runPostSearch(active.user.id, { q, cursor, limit });
        return noStoreJson(result, 200);
      }

      const result = await runUserSearch(active.user.id, { q, cursor, limit });
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/search' });
    }
  };
}

export interface DiscoverPeopleRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listDiscoverFn?: (
    viewerId: string,
    options: ListDiscoverPeopleOptions,
  ) => Promise<DiscoverPeopleResponse>;
}

export function createDiscoverPeopleGetHandler(deps: DiscoverPeopleRouteDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runDiscover =
    deps.listDiscoverFn ??
    ((viewerId, options) => listDiscoverPeople({ db: getDb() }, viewerId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const rawParams = extractQueryParams(request.url);
      const parsed = discoverPeopleQuerySchema.safeParse(rawParams);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid discovery parameters.',
        );
      }

      const result = await runDiscover(active.user.id, {
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
      });
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/discover/people' });
    }
  };
}
