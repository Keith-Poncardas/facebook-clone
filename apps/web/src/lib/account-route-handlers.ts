import { getDb } from '@repo/db';
import {
  AppError,
  changePasswordSchema,
  type UpdateProfileInput,
  updateProfileSchema,
  uuidSchema,
} from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  type DeleteAccountResult,
  deleteAccountSchema,
  deleteUserAccountHybrid,
} from './account-deletion';
import {
  changeAccountPassword,
  updateAccountAvatar,
  updateAccountProfile,
  type UpdateAvatarResult,
  type UpdateProfileResult,
} from './account-settings';
import { handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';
import { getPublicProfileByUsername, type PublicUserProfile } from './profiles';

const updateAvatarBodySchema = z.object({
  assetId: uuidSchema.nullable(),
});

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

export function createPublicProfileRouteHandler(deps: {
  loadProfile?: (username: string) => Promise<PublicUserProfile | null>;
} = {}) {
  const loadProfile = deps.loadProfile ?? ((username) => getPublicProfileByUsername(username));

  return async function GET(
    _request: Request,
    context: { params: Promise<{ username: string }> },
  ): Promise<NextResponse> {
    try {
      const { username } = await context.params;
      const profile = await loadProfile(username);
      if (!profile) {
        throw AppError.notFound('User profile not found.');
      }

      return NextResponse.json(
        { profile },
        {
          status: 200,
          headers: {
            'Cache-Control': 'public, max-age=30, stale-while-revalidate=60',
          },
        },
      );
    } catch (error) {
      return handleApiError(error, { route: '/api/users/[username]', method: 'GET' });
    }
  };
}

export function createProfileUpdateRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  updateProfile?: (
    userId: string,
    input: Pick<UpdateProfileInput, 'name' | 'username' | 'bio'>,
  ) => Promise<UpdateProfileResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runUpdate =
    deps.updateProfile ??
    ((userId, input) =>
      updateAccountProfile({ db: getDb(), redis: getRedisClient() }, userId, input));

  return async function PATCH(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = updateProfileSchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid profile update payload.',
        );
      }

      const { name, username, bio } = parsed.data;
      if (name === undefined && username === undefined && bio === undefined) {
        throw AppError.badRequest('Provide at least one of name, username, or bio.');
      }

      const result = await runUpdate(active.user.id, { name, username, bio });

      return NextResponse.json(result, {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (error) {
      return handleApiError(error, { route: '/api/me/profile', method: 'PATCH' });
    }
  };
}

export function createAvatarUpdateRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  updateAvatar?: (userId: string, assetId: string | null) => Promise<UpdateAvatarResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runUpdate =
    deps.updateAvatar ??
    ((userId, assetId) =>
      updateAccountAvatar({ db: getDb(), redis: getRedisClient() }, userId, assetId));

  return async function PATCH(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = updateAvatarBodySchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid avatar update payload.',
        );
      }

      const result = await runUpdate(active.user.id, parsed.data.assetId);

      return NextResponse.json(
        {
          image: result.image,
          avatarAssetId: result.avatarAssetId,
        },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    } catch (error) {
      return handleApiError(error, { route: '/api/me/avatar', method: 'PATCH' });
    }
  };
}

export function createPasswordChangeRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  changePassword?: (input: {
    userId: string;
    currentSessionId: string;
    currentPassword: string;
    newPassword: string;
  }) => Promise<{ revokedOtherSessions: number }>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runChange =
    deps.changePassword ??
    ((input) => changeAccountPassword({ db: getDb(), redis: getRedisClient() }, input));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = changePasswordSchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Invalid password update payload.',
        );
      }

      if (parsed.data.currentPassword === parsed.data.newPassword) {
        throw AppError.badRequest('New password must be different from your current password.');
      }

      await runChange({
        userId: active.user.id,
        currentSessionId: active.session.id,
        currentPassword: parsed.data.currentPassword,
        newPassword: parsed.data.newPassword,
      });

      return NextResponse.json(
        { updated: true },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    } catch (error) {
      return handleApiError(error, { route: '/api/me/password', method: 'POST' });
    }
  };
}

export function createAccountDeleteRouteHandler(deps: {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  deleteAccount?: (input: {
    userId: string;
    sessionCreatedAt: Date;
    confirmText: 'DELETE';
    currentPassword?: string;
  }) => Promise<DeleteAccountResult>;
} = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runDelete =
    deps.deleteAccount ??
    ((input) => deleteUserAccountHybrid({ db: getDb(), redis: getRedisClient() }, input));

  return async function DELETE(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = deleteAccountSchema.safeParse(rawBody);

      if (!parsed.success) {
        throw AppError.validation(
          parsed.error.issues.map((issue) => ({
            path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
            message: issue.message,
          })),
          'Please confirm deletion by typing DELETE.',
        );
      }

      await runDelete({
        userId: active.user.id,
        sessionCreatedAt: active.session.createdAt,
        confirmText: parsed.data.confirmText,
        currentPassword: parsed.data.currentPassword,
      });

      const response = NextResponse.json(
        { deleted: true },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        },
      );

      // Expire Better Auth session cookies (both dev HTTP and prod __Secure- HTTPS variants)
      response.headers.append(
        'Set-Cookie',
        'better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax',
      );
      response.headers.append(
        'Set-Cookie',
        '__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure',
      );

      return response;
    } catch (error) {
      return handleApiError(error, { route: '/api/me/account', method: 'DELETE' });
    }
  };
}
