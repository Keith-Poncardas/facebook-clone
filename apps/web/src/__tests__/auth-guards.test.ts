import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@repo/shared';

const redirectMock = vi.fn((url: string): never => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));

import {
  requireApiSession,
  requirePageSession,
  sanitizeCallbackUrl,
} from '@/lib/auth-guards';

describe('@repo/web auth guards & callback URL sanitization', () => {
  it('allows relative same-origin callback URLs and rejects open redirects', () => {
    expect(sanitizeCallbackUrl('/')).toBe('/');
    expect(sanitizeCallbackUrl('/u/alice?tab=posts')).toBe('/u/alice?tab=posts');
    expect(sanitizeCallbackUrl('https://evil.example/phish')).toBe('/');
    expect(sanitizeCallbackUrl('//evil.example/phish')).toBe('/');
    expect(sanitizeCallbackUrl('/\\evil.example')).toBe('/');
    expect(sanitizeCallbackUrl('javascript:alert(1)')).toBe('/');
    expect(sanitizeCallbackUrl(undefined)).toBe('/');
  });

  it('throws 401 AppError from requireApiSession when unauthenticated', async () => {
    const mockAuth = {
      api: {
        getSession: vi.fn().mockResolvedValue(null),
      },
    };

    let caught: unknown;
    try {
      await requireApiSession(new Headers(), mockAuth as never);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(401);
    expect((caught as AppError).code).toBe('UNAUTHORIZED');
  });

  it('returns active session from requireApiSession when authenticated', async () => {
    const expiresAt = new Date('2026-12-10T00:00:00Z');
    const mockAuth = {
      api: {
        getSession: vi.fn().mockResolvedValue({
          session: { id: 'sess-1', userId: 'user-1', expiresAt },
          user: {
            id: 'user-1',
            name: 'Alice',
            email: 'alice@example.com',
            username: 'alice',
            image: null,
            bio: null,
            themePreference: 'dark',
          },
        }),
      },
    };

    const active = await requireApiSession(new Headers(), mockAuth as never);
    expect(active.user.username).toBe('alice');
    expect(active.user.themePreference).toBe('dark');
  });

  it('redirects unauthenticated page visitors to /auth/sign-in with safe callbackUrl (omitting callbackUrl for /)', async () => {
    redirectMock.mockClear();

    let caughtRoot: unknown;
    try {
      await requirePageSession('/', async () => null);
    } catch (error) {
      caughtRoot = error;
    }

    expect(redirectMock).toHaveBeenCalledWith('/auth/sign-in');
    expect((caughtRoot as Error).message).toContain('NEXT_REDIRECT');

    redirectMock.mockClear();

    let caught: unknown;
    try {
      await requirePageSession('/messages', async () => null);
    } catch (error) {
      caught = error;
    }

    expect(redirectMock).toHaveBeenCalledWith('/auth/sign-in?callbackUrl=%2Fmessages');
    expect((caught as Error).message).toContain('NEXT_REDIRECT');
  });
});
