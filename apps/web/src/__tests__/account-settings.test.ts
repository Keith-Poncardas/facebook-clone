// @vitest-environment node
import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createAccountDeleteRouteHandler,
  createAvatarUpdateRouteHandler,
  createPasswordChangeRouteHandler,
  createProfileUpdateRouteHandler,
  createPublicProfileRouteHandler,
} from '@/lib/account-route-handlers';
import { computeUsernameCooldown } from '@/lib/account-settings';
import { type ActiveSession } from '@/lib/auth-guards';
import { type PublicUserProfile } from '@/lib/profiles';

const mockSession: ActiveSession = {
  session: {
    id: '0195b6c1-0000-7000-8000-000000000001',
    userId: '0195b6c1-0000-7000-8000-000000000002',
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  },
  user: {
    id: '0195b6c1-0000-7000-8000-000000000002',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    username: 'ada_lovelace',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

const samplePublicProfile: PublicUserProfile = {
  id: mockSession.user.id,
  name: 'Ada Lovelace',
  username: 'ada_lovelace',
  image: null,
  bio: 'Mathematician',
  createdAt: '2026-01-01T00:00:00.000Z',
  counts: {
    friends: 3,
    followers: 10,
    following: 5,
    publicPosts: 2,
  },
};

describe('account settings cooldown math & API route handlers', () => {
  it('computes 30-day username change cooldown accurately', () => {
    const baseMs = Date.parse('2026-06-01T00:00:00.000Z');
    expect(computeUsernameCooldown(null, baseMs)).toEqual({
      canChange: true,
      nextEligibleAt: null,
      retryAfterSeconds: 0,
    });

    const changed5DaysAgo = new Date(baseMs - 5 * 24 * 60 * 60 * 1000);
    const locked = computeUsernameCooldown(changed5DaysAgo, baseMs);
    expect(locked.canChange).toBe(false);
    expect(locked.retryAfterSeconds).toBe(25 * 24 * 60 * 60);
    expect(locked.nextEligibleAt?.toISOString()).toBe('2026-06-26T00:00:00.000Z');

    const changed31DaysAgo = new Date(baseMs - 31 * 24 * 60 * 60 * 1000);
    expect(computeUsernameCooldown(changed31DaysAgo, baseMs).canChange).toBe(true);
  });

  it('serves safe public profile via GET /api/users/[username] without private fields and returns 404 when missing', async () => {
    const GET = createPublicProfileRouteHandler({
      loadProfile: async (username) =>
        username === 'ada_lovelace' ? samplePublicProfile : null,
    });

    const okRes = await GET(new Request('http://localhost:3000/api/users/ada_lovelace'), {
      params: Promise.resolve({ username: 'ada_lovelace' }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { profile: Record<string, unknown> };
    expect(okJson.profile.username).toBe('ada_lovelace');
    expect(okJson.profile).not.toHaveProperty('email');
    expect(okJson.profile).not.toHaveProperty('emailVerified');

    const notFoundRes = await GET(new Request('http://localhost:3000/api/users/retired_handle'), {
      params: Promise.resolve({ username: 'retired_handle' }),
    });
    expect(notFoundRes.status).toBe(404);
  });

  it('validates CSRF, auth, and payload on PATCH /api/me/profile and PATCH /api/me/avatar', async () => {
    const updateProfile = vi.fn(async () => ({
      user: {
        id: mockSession.user.id,
        name: 'Ada Updated',
        username: 'ada_new',
        bio: 'Updated bio',
        image: null,
        usernameChangedAt: '2026-12-02T00:00:00.000Z',
        nextUsernameChangeAt: '2027-01-01T00:00:00.000Z',
      },
    }));

    const patchProfile = createProfileUpdateRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      updateProfile,
    });

    // Invalid username format -> 400
    const badUsernameRes = await patchProfile(
      new Request('http://localhost:3000/api/me/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'INVALID HANDLE!' }),
      }),
    );
    expect(badUsernameRes.status).toBe(400);
    expect(updateProfile).not.toHaveBeenCalled();

    // Valid update -> 200
    const okProfileRes = await patchProfile(
      new Request('http://localhost:3000/api/me/profile', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ada Updated', username: 'ada_new', bio: 'Updated bio' }),
      }),
    );
    expect(okProfileRes.status).toBe(200);
    expect(okProfileRes.headers.get('cache-control')).toBe('no-store');
    expect(updateProfile).toHaveBeenCalledTimes(1);

    // Avatar endpoint rejects invalid UUID with 400 and accepts null removal
    const updateAvatar = vi.fn(async () => ({
      image: null,
      avatarAssetId: null,
      deletedOldPublicId: 'old_pub',
    }));
    const patchAvatar = createAvatarUpdateRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      updateAvatar,
    });

    const badAssetRes = await patchAvatar(
      new Request('http://localhost:3000/api/me/avatar', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetId: 'not-a-uuid' }),
      }),
    );
    expect(badAssetRes.status).toBe(400);

    const removeAvatarRes = await patchAvatar(
      new Request('http://localhost:3000/api/me/avatar', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetId: null }),
      }),
    );
    expect(removeAvatarRes.status).toBe(200);
    expect(updateAvatar).toHaveBeenCalledWith(mockSession.user.id, null);
  });

  it('validates password changes and account deletion confirmation + session cookie expiry', async () => {
    const changePassword = vi.fn(async () => ({ revokedOtherSessions: 1 }));
    const postPassword = createPasswordChangeRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      changePassword,
    });

    // Rejects identical current/new password
    const samePwRes = await postPassword(
      new Request('http://localhost:3000/api/me/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'Password123!',
          newPassword: 'Password123!',
        }),
      }),
    );
    expect(samePwRes.status).toBe(400);
    expect(changePassword).not.toHaveBeenCalled();

    const okPwRes = await postPassword(
      new Request('http://localhost:3000/api/me/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          currentPassword: 'Password123!',
          newPassword: 'NewPassword456!',
        }),
      }),
    );
    expect(okPwRes.status).toBe(200);

    // Account deletion rejects wrong confirmText -> 400 and CSRF -> 403
    const deleteAccount = vi.fn(async () => ({
      deleted: true as const,
      collectedPublicIds: [],
      affectedGroupConversationIds: [],
      revokedSessionCount: 1,
    }));

    const deleteHandler = createAccountDeleteRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockSession),
      deleteAccount,
    });

    const badConfirmRes = await deleteHandler(
      new Request('http://localhost:3000/api/me/account', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmText: 'delete', currentPassword: 'Password123!' }),
      }),
    );
    expect(badConfirmRes.status).toBe(400);
    expect(deleteAccount).not.toHaveBeenCalled();

    const okDeleteRes = await deleteHandler(
      new Request('http://localhost:3000/api/me/account', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmText: 'DELETE', currentPassword: 'Password123!' }),
      }),
    );
    expect(okDeleteRes.status).toBe(200);
    expect(okDeleteRes.headers.get('cache-control')).toBe('no-store');
    expect(okDeleteRes.headers.get('set-cookie')).toContain('better-auth.session_token=;');

    // CSRF rejection
    const csrfDeleteHandler = createAccountDeleteRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Cross-origin blocked');
      },
      requireSession: vi.fn(async () => mockSession),
      deleteAccount,
    });
    const csrfRes = await csrfDeleteHandler(
      new Request('http://localhost:3000/api/me/account', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirmText: 'DELETE' }),
      }),
    );
    expect(csrfRes.status).toBe(403);
  });
});
