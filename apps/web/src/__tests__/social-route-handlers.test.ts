// @vitest-environment node
import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import { canonicalUserPair, type ViewerRelationship } from '@/lib/social-relationships';
import {
  createAcceptFriendRequestRouteHandler,
  createCancelFriendRequestRouteHandler,
  createFollowUserRouteHandler,
  createListFriendRequestsRouteHandler,
  createListMyFriendsRouteHandler,
  createPublicSocialListRouteHandler,
  createRejectFriendRequestRouteHandler,
  createSendFriendRequestRouteHandler,
  createUnfollowUserRouteHandler,
  createUnfriendRouteHandler,
  createViewerRelationshipRouteHandler,
} from '@/lib/social-route-handlers';

const USER_A = '0195a000-0000-7000-8000-000000000001';
const USER_B = '0195a000-0000-7000-8000-000000000002';

function makeSession(userId = USER_A): ActiveSession {
  return {
    session: {
      id: '0195a000-0000-7000-8000-000000000099',
      userId,
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
    },
    user: {
      id: userId,
      name: 'Alice Rivera',
      email: 'alice@example.com',
      username: 'alice_dev',
      image: null,
      bio: null,
      themePreference: 'system',
    },
  };
}

function makeRelationship(overrides: Partial<ViewerRelationship> = {}): ViewerRelationship {
  return {
    targetUserId: USER_B,
    friendshipStatus: 'NONE',
    isFollowing: false,
    isFollowedBy: false,
    ...overrides,
  };
}

describe('canonicalUserPair', () => {
  it('orders any two distinct UUIDs deterministically regardless of argument order', () => {
    expect(canonicalUserPair(USER_A, USER_B)).toEqual([USER_A, USER_B]);
    expect(canonicalUserPair(USER_B, USER_A)).toEqual([USER_A, USER_B]);
    expect(canonicalUserPair(USER_B.toUpperCase(), USER_A.toUpperCase())).toEqual([USER_A, USER_B]);
  });

  it('rejects self-pair with AppError 400', () => {
    let caught: unknown;
    try {
      canonicalUserPair(USER_A, USER_A.toUpperCase());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(400);
  });
});

describe('social route handlers (CSRF, auth, validation, rate limits, happy paths)', () => {
  it('POST /api/friends/requests rejects cross-origin (403), unauthenticated (401), bad JSON/UUID (400), and propagates rate limit (429 + Retry-After)', async () => {
    const csrfBlocked = createSendFriendRequestRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Cross-origin request blocked.');
      },
    });
    const csrfRes = await csrfBlocked(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(csrfRes.status).toBe(403);

    const unauthHandler = createSendFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => {
        throw AppError.unauthorized();
      },
    });
    const unauthRes = await unauthHandler(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(unauthRes.status).toBe(401);

    const badPayloadHandler = createSendFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
    });
    const badRes = await badPayloadHandler(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: 'not-a-uuid' }),
      }),
    );
    expect(badRes.status).toBe(400);

    const rateLimitedHandler = createSendFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      sendRequest: async () => {
        throw AppError.rateLimited(45, {
          'Retry-After': '45',
          'X-RateLimit-Limit': '30',
          'X-RateLimit-Remaining': '0',
        });
      },
    });
    const rlRes = await rateLimitedHandler(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get('retry-after')).toBe('45');
    expect(rlRes.headers.get('cache-control')).toBe('no-store');
  });

  it('POST /api/friends/requests returns 201 for REQUEST_SENT and 200 for AUTO_ACCEPTED', async () => {
    const sentHandler = createSendFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      sendRequest: async () => ({
        action: 'REQUEST_SENT',
        autoAccepted: false,
        relationship: makeRelationship({ friendshipStatus: 'PENDING_OUTGOING' }),
      }),
    });
    const sentRes = await sentHandler(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(sentRes.status).toBe(201);

    const autoAcceptedHandler = createSendFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      sendRequest: async () => ({
        action: 'AUTO_ACCEPTED',
        autoAccepted: true,
        relationship: makeRelationship({ friendshipStatus: 'FRIENDS' }),
      }),
    });
    const autoRes = await autoAcceptedHandler(
      new Request('http://localhost:3000/api/friends/requests', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(autoRes.status).toBe(200);
    const body = (await autoRes.json()) as { autoAccepted: boolean };
    expect(body.autoAccepted).toBe(true);
  });

  it('validates UUID path params on accept, reject, cancel, unfriend, unfollow, and relationship routes', async () => {
    const acceptHandler = createAcceptFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
    });
    const badAccept = await acceptHandler(
      new Request('http://localhost:3000/api/friends/requests/bad/accept', { method: 'POST' }),
      { params: Promise.resolve({ userId: 'bad-id' }) },
    );
    expect(badAccept.status).toBe(400);

    const rejectHandler = createRejectFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      rejectRequest: async () => {
        throw AppError.forbidden('You cannot reject an outgoing friend request.');
      },
    });
    const forbiddenReject = await rejectHandler(
      new Request(`http://localhost:3000/api/friends/requests/${USER_B}/reject`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ userId: USER_B }) },
    );
    expect(forbiddenReject.status).toBe(403);

    const cancelHandler = createCancelFriendRequestRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      cancelRequest: async () => ({ relationship: makeRelationship() }),
    });
    const okCancel = await cancelHandler(
      new Request(`http://localhost:3000/api/friends/requests/${USER_B}`, { method: 'DELETE' }),
      { params: Promise.resolve({ userId: USER_B }) },
    );
    expect(okCancel.status).toBe(200);

    const unfriendHandler = createUnfriendRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      unfriend: async () => ({
        relationship: makeRelationship({ friendshipStatus: 'NONE', isFollowing: true }),
      }),
    });
    const okUnfriend = await unfriendHandler(
      new Request(`http://localhost:3000/api/friends/${USER_B}`, { method: 'DELETE' }),
      { params: Promise.resolve({ userId: USER_B }) },
    );
    expect(okUnfriend.status).toBe(200);

    const relationshipHandler = createViewerRelationshipRouteHandler({
      requireSession: async () => makeSession(),
      loadRelationship: async () => makeRelationship({ friendshipStatus: 'FRIENDS' }),
    });
    const relRes = await relationshipHandler(
      new Request(`http://localhost:3000/api/social/relationship/${USER_B}`),
      { params: Promise.resolve({ userId: USER_B }) },
    );
    expect(relRes.status).toBe(200);
    expect(relRes.headers.get('cache-control')).toBe('no-store');
  });

  it('POST /api/follows and DELETE /api/follows/[userId] return 201/200 without modifying friendships', async () => {
    const followSpy = vi.fn(async () => ({
      following: true as const,
      created: true,
      relationship: makeRelationship({ friendshipStatus: 'NONE', isFollowing: true }),
    }));
    const followHandler = createFollowUserRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      follow: followSpy,
    });
    const followRes = await followHandler(
      new Request('http://localhost:3000/api/follows', {
        method: 'POST',
        body: JSON.stringify({ targetUserId: USER_B }),
      }),
    );
    expect(followRes.status).toBe(201);
    expect(followSpy).toHaveBeenCalledWith(USER_A, USER_B);

    const unfollowHandler = createUnfollowUserRouteHandler({
      assertOrigin: () => {},
      requireSession: async () => makeSession(),
      unfollow: async () => ({
        following: false,
        removed: true,
        relationship: makeRelationship({ friendshipStatus: 'FRIENDS', isFollowing: false }),
      }),
    });
    const unfollowRes = await unfollowHandler(
      new Request(`http://localhost:3000/api/follows/${USER_B}`, { method: 'DELETE' }),
      { params: Promise.resolve({ userId: USER_B }) },
    );
    expect(unfollowRes.status).toBe(200);
    const body = (await unfollowRes.json()) as {
      following: boolean;
      relationship: ViewerRelationship;
    };
    expect(body.following).toBe(false);
    expect(body.relationship.friendshipStatus).toBe('FRIENDS');
  });

  it('enforces auth on private list routes and sets appropriate cache headers on public social lists', async () => {
    const myFriendsHandler = createListMyFriendsRouteHandler({
      requireSession: async () => {
        throw AppError.unauthorized();
      },
    });
    const unauthFriends = await myFriendsHandler(new Request('http://localhost:3000/api/friends'));
    expect(unauthFriends.status).toBe(401);

    const requestsHandler = createListFriendRequestsRouteHandler({
      requireSession: async () => makeSession(),
    });
    const badDirection = await requestsHandler(
      new Request('http://localhost:3000/api/friends/requests?direction=invalid'),
    );
    expect(badDirection.status).toBe(400);

    const publicListHandler = createPublicSocialListRouteHandler('followers', {
      resolveUsername: async (username) => (username === 'alice_dev' ? USER_A : null),
      getOptionalSession: async () => null,
      loadList: async () => ({ items: [], nextCursor: null }),
    });
    const notFoundRes = await publicListHandler(
      new Request('http://localhost:3000/api/users/unknown_user/followers'),
      { params: Promise.resolve({ username: 'unknown_user' }) },
    );
    expect(notFoundRes.status).toBe(404);

    const publicOkRes = await publicListHandler(
      new Request('http://localhost:3000/api/users/alice_dev/followers'),
      { params: Promise.resolve({ username: 'alice_dev' }) },
    );
    expect(publicOkRes.status).toBe(200);
    expect(publicOkRes.headers.get('cache-control')).toContain('public');

    const authedListHandler = createPublicSocialListRouteHandler('followers', {
      resolveUsername: async () => USER_A,
      getOptionalSession: async () => makeSession(USER_B),
      loadList: async () => ({ items: [], nextCursor: null }),
    });
    const authedOkRes = await authedListHandler(
      new Request('http://localhost:3000/api/users/alice_dev/followers'),
      { params: Promise.resolve({ username: 'alice_dev' }) },
    );
    expect(authedOkRes.status).toBe(200);
    expect(authedOkRes.headers.get('cache-control')).toBe('no-store');
  });
});
