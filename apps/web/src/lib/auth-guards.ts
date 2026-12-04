import { cache } from 'react';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppError, type ThemePreference } from '@repo/shared';
import { type AuthInstance, getAuth } from './auth';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  username: string;
  image: string | null;
  bio: string | null;
  themePreference: ThemePreference;
}

export interface ActiveSession {
  session: {
    id: string;
    userId: string;
    createdAt: Date;
    expiresAt: Date;
  };
  user: SessionUser;
}

type SessionResolver = {
  api: {
    getSession: AuthInstance['api']['getSession'];
  };
};

/**
 * Prevents open-redirect attacks by permitting only relative same-origin paths.
 */
export function sanitizeCallbackUrl(
  rawUrl: string | null | undefined,
  fallback = '/',
): string {
  if (!rawUrl) {
    return fallback;
  }

  const trimmed = rawUrl.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\r\n\t]/.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

function normalizeThemePreference(value: unknown): ThemePreference {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return 'system';
}

export async function readSessionFromHeaders(
  requestHeaders: Headers,
  authResolver?: SessionResolver,
): Promise<ActiveSession | null> {
  const auth = authResolver ?? getAuth();
  const result = await auth.api.getSession({ headers: requestHeaders });

  if (!result || !result.session || !result.user) {
    return null;
  }

  const rawUser = result.user as typeof result.user & {
    username?: string | null;
    bio?: string | null;
    themePreference?: string | null;
  };

  const rawSession = result.session as typeof result.session & {
    createdAt?: Date | string | null;
  };

  return {
    session: {
      id: result.session.id,
      userId: result.session.userId,
      createdAt: rawSession.createdAt ? new Date(rawSession.createdAt) : new Date(),
      expiresAt: new Date(result.session.expiresAt),
    },
    user: {
      id: rawUser.id,
      name: rawUser.name,
      email: rawUser.email,
      username: rawUser.username ?? '',
      image: rawUser.image ?? null,
      bio: rawUser.bio ?? null,
      themePreference: normalizeThemePreference(rawUser.themePreference),
    },
  };
}

/**
 * Request-memoized server session reader for Server Components and Server Actions.
 */
export const getServerSession = cache(async (): Promise<ActiveSession | null> => {
  const requestHeaders = await headers();
  return readSessionFromHeaders(requestHeaders);
});

/**
 * Guard for protected Next.js App Router pages. Redirects unauthenticated visitors
 * cleanly to `/auth/sign-in` (omitting `callbackUrl` for `/` since `/` is the default
 * post-login destination, and passing a sanitized relative `callbackUrl` otherwise).
 */
export async function requirePageSession(
  callbackUrl = '/',
  sessionLoader: () => Promise<ActiveSession | null> = getServerSession,
): Promise<ActiveSession> {
  const active = await sessionLoader();
  if (!active) {
    const safeCallback = sanitizeCallbackUrl(callbackUrl, '/');
    if (safeCallback === '/') {
      redirect('/auth/sign-in');
    }
    redirect(`/auth/sign-in?callbackUrl=${encodeURIComponent(safeCallback)}`);
  }
  return active;
}

/**
 * Guard for protected Route Handlers and Server Actions. Throws a sanitized
 * HTTP 401 `AppError` when no valid session exists.
 */
export async function requireApiSession(
  requestHeaders?: Headers,
  authResolver?: SessionResolver,
): Promise<ActiveSession> {
  const resolvedHeaders = requestHeaders ?? (await headers());
  const active = await readSessionFromHeaders(resolvedHeaders, authResolver);

  if (!active) {
    throw AppError.unauthorized('Authentication required.');
  }

  return active;
}
