import { eq, getDb, users } from '@repo/db';
import {
  AppError,
  cursorPaginationSchema,
  type FriendRequestDirection,
  friendRequestsQuerySchema,
  socialTargetUserSchema,
  usernameSchema,
  uuidSchema,
} from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { handleApiError } from './api-error';
import { type ActiveSession, readSessionFromHeaders, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';
import {
  type FollowResult,
  followUser,
  listUserFollowers,
  listUserFollowing,
  type UnfollowResult,
  unfollowUser,
} from './follows';
import {
  acceptFriendRequest,
  cancelFriendRequest,
  type FriendMutationResult,
  listPendingFriendRequests,
  listUserFriends,
  type PendingFriendRequestsList,
  rejectFriendRequest,
  type SendFriendRequestResult,
  sendFriendRequest,
  unfriendUser,
} from './friendships';
import {
  getViewerRelationship,
  type PaginatedSocialList,
  type ViewerRelationship,
} from './social-relationships';

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

function parseUuidParam(rawUserId: string, label = 'userId'): string {
  const parsed = uuidSchema.safeParse(rawUserId);
  if (!parsed.success) {
    throw AppError.validation(
      [{ path: label, message: 'Must be a valid UUID.' }],
      'Invalid user identifier.',
    );
  }
  return parsed.data;
}

function parsePaginationFromUrl(urlString: string) {
  const url = new URL(urlString);
  const raw = {
    cursor: url.searchParams.get('cursor') ?? undefined,
    limit: url.searchParams.get('limit') ?? undefined,
  };
  const parsed = cursorPaginationSchema.safeParse(raw);
  if (!parsed.success) {
    throw AppError.validation(
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
        message: issue.message,
      })),
      'Invalid pagination query parameters.',
    );
  }
  return parsed.data;
}

async function resolveUserIdByUsername(rawUsername: string): Promise<string | null> {
  const normalized = rawUsername.trim().toLowerCase();
  if (!usernameSchema.safeParse(normalized).success) {
    return null;
  }
  const db = getDb();
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, normalized))
    .limit(1);
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------
// Authenticated Caller Friendships Routes
// ---------------------------------------------------------------------------

export function createListMyFriendsRouteHandler(deps: {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listFriends?: (
    userId: string,
    options: { cursor?: string; limit: number; viewerId: string },
  ) => Promise<PaginatedSocialList>;
} = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const loadFriends =
    deps.listFriends ?? ((userId, options) => listUserFriends(getDb(), userId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { cursor, limit } = parsePaginationFromUrl(request.url);
      const result = await loadFriends(active.user.id, {
        cursor,
        limit,
        viewerId: active.user.id,
      });

      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/friends', method: 'GET' });
    }
  };
}

export function createListFriendRequestsRouteHandler(deps: {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listRequests?: (
    userId: string,
    options: { direction: FriendRequestDirection; cursor?: string; limit: number },
  ) => Promise<PendingFriendRequestsList>;
} = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const loadRequests =
    deps.listRequests ??
    ((userId, options) => listPendingFriendRequests(getDb(), userId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const url = new URL(request.url);
      const parsed = friendRequestsQuerySchema.safeParse({
        direction: url.searchParams.get('direction') ?? undefined,
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      });

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid friend requests query parameters.',
        );
      }

      const result = await loadRequests(active.user.id, parsed.data);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/friends/requests', method: 'GET' });
    }
  };
}

export function createSendFriendRequestRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  sendRequest?: (actorId: string, targetUserId: string) => Promise<SendFriendRequestResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runSend =
    deps.sendRequest ??
    ((actorId, targetUserId) =>
      sendFriendRequest({ db: getDb(), redis: getRedisClient() }, actorId, targetUserId));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = socialTargetUserSchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid friend request payload.',
        );
      }

      const result = await runSend(active.user.id, parsed.data.targetUserId);
      const status = result.action === 'REQUEST_SENT' ? 201 : 200;

      return NextResponse.json(result, {
        status,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/friends/requests', method: 'POST' });
    }
  };
}

export function createAcceptFriendRequestRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  acceptRequest?: (actorId: string, requesterUserId: string) => Promise<FriendMutationResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runAccept =
    deps.acceptRequest ??
    ((actorId, requesterUserId) =>
      acceptFriendRequest({ db: getDb(), redis: getRedisClient() }, actorId, requesterUserId));

  return async function POST(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);

      const result = await runAccept(active.user.id, targetUserId);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, {
        route: '/api/friends/requests/[userId]/accept',
        method: 'POST',
      });
    }
  };
}

export function createRejectFriendRequestRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  rejectRequest?: (actorId: string, requesterUserId: string) => Promise<FriendMutationResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runReject =
    deps.rejectRequest ??
    ((actorId, requesterUserId) =>
      rejectFriendRequest({ db: getDb(), redis: getRedisClient() }, actorId, requesterUserId));

  return async function POST(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);

      const result = await runReject(active.user.id, targetUserId);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, {
        route: '/api/friends/requests/[userId]/reject',
        method: 'POST',
      });
    }
  };
}

export function createCancelFriendRequestRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  cancelRequest?: (actorId: string, targetUserId: string) => Promise<FriendMutationResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runCancel =
    deps.cancelRequest ??
    ((actorId, targetUserId) =>
      cancelFriendRequest({ db: getDb(), redis: getRedisClient() }, actorId, targetUserId));

  return async function DELETE(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);

      const result = await runCancel(active.user.id, targetUserId);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, {
        route: '/api/friends/requests/[userId]',
        method: 'DELETE',
      });
    }
  };
}

export function createUnfriendRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  unfriend?: (actorId: string, targetUserId: string) => Promise<FriendMutationResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runUnfriend =
    deps.unfriend ??
    ((actorId, targetUserId) =>
      unfriendUser({ db: getDb(), redis: getRedisClient() }, actorId, targetUserId));

  return async function DELETE(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);

      const result = await runUnfriend(active.user.id, targetUserId);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/friends/[userId]', method: 'DELETE' });
    }
  };
}

// ---------------------------------------------------------------------------
// Independent Follows Routes
// ---------------------------------------------------------------------------

export function createFollowUserRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  follow?: (actorId: string, targetUserId: string) => Promise<FollowResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runFollow =
    deps.follow ??
    ((actorId, targetUserId) =>
      followUser({ db: getDb(), redis: getRedisClient() }, actorId, targetUserId));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = socialTargetUserSchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid follow request payload.',
        );
      }

      const result = await runFollow(active.user.id, parsed.data.targetUserId);
      return NextResponse.json(result, {
        status: result.created ? 201 : 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/follows', method: 'POST' });
    }
  };
}

export function createUnfollowUserRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  unfollow?: (actorId: string, targetUserId: string) => Promise<UnfollowResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runUnfollow =
    deps.unfollow ??
    ((actorId, targetUserId) =>
      unfollowUser({ db: getDb(), redis: getRedisClient() }, actorId, targetUserId));

  return async function DELETE(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);

      const result = await runUnfollow(active.user.id, targetUserId);
      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/follows/[userId]', method: 'DELETE' });
    }
  };
}

// ---------------------------------------------------------------------------
// Public Profile Social Lists & Authenticated Relationship Lookup
// ---------------------------------------------------------------------------

export function createPublicSocialListRouteHandler(
  kind: 'friends' | 'followers' | 'following',
  deps: {
    resolveUsername?: (username: string) => Promise<string | null>;
    getOptionalSession?: (headers: Headers) => Promise<ActiveSession | null>;
    loadList?: (
      targetUserId: string,
      options: { cursor?: string; limit: number; viewerId: string | null },
    ) => Promise<PaginatedSocialList>;
  } = {},
) {
  const findUserId = deps.resolveUsername ?? resolveUserIdByUsername;
  const loadOptionalSession =
    deps.getOptionalSession ?? ((headers) => readSessionFromHeaders(headers));
  const loadList =
    deps.loadList ??
    ((targetUserId, options) => {
      const db = getDb();
      if (kind === 'friends') {
        return listUserFriends(db, targetUserId, options);
      }
      if (kind === 'followers') {
        return listUserFollowers(db, targetUserId, options);
      }
      return listUserFollowing(db, targetUserId, options);
    });

  return async function GET(
    request: Request,
    context: { params: Promise<{ username: string }> },
  ): Promise<NextResponse> {
    try {
      const { username } = await context.params;
      const { cursor, limit } = parsePaginationFromUrl(request.url);
      const [targetUserId, session] = await Promise.all([
        findUserId(username),
        loadOptionalSession(request.headers),
      ]);

      if (!targetUserId) {
        throw AppError.notFound('User profile not found.');
      }

      const viewerId = session?.user.id ?? null;
      const result = await loadList(targetUserId, { cursor, limit, viewerId });

      return NextResponse.json(result, {
        status: 200,
        headers: {
          'Cache-Control': viewerId
            ? 'no-store'
            : 'public, max-age=15, stale-while-revalidate=30',
        },
      });
    } catch (error) {
      return handleApiError(error, {
        route: `/api/users/[username]/${kind}`,
        method: 'GET',
      });
    }
  };
}

export function createViewerRelationshipRouteHandler(deps: {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  loadRelationship?: (viewerId: string, targetUserId: string) => Promise<ViewerRelationship>;
} = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runLoad =
    deps.loadRelationship ??
    ((viewerId, targetUserId) => getViewerRelationship(getDb(), viewerId, targetUserId));

  return async function GET(
    request: Request,
    context: { params: Promise<{ userId: string }> },
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { userId } = await context.params;
      const targetUserId = parseUuidParam(userId);
      const relationship = await runLoad(active.user.id, targetUserId);

      return NextResponse.json(
        { relationship },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    } catch (error) {
      return handleApiError(error, {
        route: '/api/social/relationship/[userId]',
        method: 'GET',
      });
    }
  };
}
