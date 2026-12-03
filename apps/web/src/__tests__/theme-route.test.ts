import { AppError } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '@/lib/auth-guards';
import { createThemeRouteHandler } from '@/lib/theme-route-handler';

const mockActiveSession: ActiveSession = {
  session: {
    id: '0195b6c1-0000-7000-8000-000000000001',
    userId: '0195b6c1-0000-7000-8000-000000000002',
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  },
  user: {
    id: '0195b6c1-0000-7000-8000-000000000002',
    name: 'Test User',
    email: 'test@example.com',
    username: 'test_user',
    image: null,
    bio: null,
    themePreference: 'system',
  },
};

describe('PATCH /api/me/theme route handler', () => {
  it('rejects cross-origin CSRF requests with HTTP 403', async () => {
    const updateUserTheme = vi.fn();
    const PATCH = createThemeRouteHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Cross-origin request blocked.');
      },
      requireSession: vi.fn(async () => mockActiveSession),
      updateUserTheme,
      syncSessionCache: vi.fn(),
    });

    const response = await PATCH(
      new Request('http://localhost:3000/api/me/theme', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ themePreference: 'dark' }),
      }),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(updateUserTheme).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with HTTP 401', async () => {
    const updateUserTheme = vi.fn();
    const PATCH = createThemeRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => {
        throw AppError.unauthorized('Authentication required.');
      }),
      updateUserTheme,
      syncSessionCache: vi.fn(),
    });

    const response = await PATCH(
      new Request('http://localhost:3000/api/me/theme', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ themePreference: 'dark' }),
      }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(updateUserTheme).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON and invalid theme enum values with HTTP 400', async () => {
    const updateUserTheme = vi.fn();
    const PATCH = createThemeRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockActiveSession),
      updateUserTheme,
      syncSessionCache: vi.fn(),
    });

    const badJsonRes = await PATCH(
      new Request('http://localhost:3000/api/me/theme', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: '{invalid-json',
      }),
    );
    expect(badJsonRes.status).toBe(400);

    const invalidEnumRes = await PATCH(
      new Request('http://localhost:3000/api/me/theme', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ themePreference: 'sepia' }),
      }),
    );
    expect(invalidEnumRes.status).toBe(400);
    expect(updateUserTheme).not.toHaveBeenCalled();
  });

  it('persists valid themePreference, syncs session cache, sets sb_theme cookie, and returns 200', async () => {
    const updateUserTheme = vi.fn(async () => undefined);
    const syncSessionCache = vi.fn(async () => undefined);
    const PATCH = createThemeRouteHandler({
      assertOrigin: () => undefined,
      requireSession: vi.fn(async () => mockActiveSession),
      updateUserTheme,
      syncSessionCache,
    });

    const response = await PATCH(
      new Request('http://localhost:3000/api/me/theme', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ themePreference: 'dark' }),
      }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toContain('sb_theme=dark');
    expect(response.headers.get('set-cookie')).toContain('SameSite=Lax');

    const body = (await response.json()) as { themePreference: string };
    expect(body).toEqual({ themePreference: 'dark' });
    expect(updateUserTheme).toHaveBeenCalledWith(mockActiveSession.user.id, 'dark');
    expect(syncSessionCache).toHaveBeenCalledWith(mockActiveSession.user.id, 'dark');
  });
});
