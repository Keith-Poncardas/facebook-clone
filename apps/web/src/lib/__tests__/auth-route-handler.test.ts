import { REDIS_CHANNELS } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '../auth-guards';
import { createAuthRouteHandlers } from '../auth-route-handler';

const USER_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const SESSION_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a2';

function makeActiveSession(): ActiveSession {
  return {
    session: {
      id: SESSION_ID,
      userId: USER_ID,
      createdAt: new Date('2026-12-02T09:00:00.000Z'),
      expiresAt: new Date('2026-12-09T09:00:00.000Z'),
    },
    user: {
      id: USER_ID,
      name: 'Alice',
      email: 'alice@example.com',
      username: 'alice',
      image: null,
      bio: null,
      themePreference: 'system',
    },
  };
}

describe('createAuthRouteHandlers sign-out realtime disconnect', () => {
  it('publishes rt:control:disconnect with sessionId after successful POST /api/auth/sign-out', async () => {
    const publish = vi.fn(async () => 1);
    const handlers = createAuthRouteHandlers({
      getHandlers: () => ({
        GET: vi.fn(async () => new Response('ok', { status: 200 })),
        POST: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
      }),
      getRedis: () => ({
        eval: vi.fn(async () => [1, 9, Date.now() + 60_000, 0]),
        publish,
      }),
      readSession: vi.fn(async () => makeActiveSession()),
    });

    const response = await handlers.POST(
      new Request('http://localhost:3000/api/auth/sign-out', { method: 'POST' }),
    );
    expect(response.status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      REDIS_CHANNELS.CONTROL_DISCONNECT,
      JSON.stringify({
        userId: USER_ID,
        reason: 'session_revoked',
        sessionId: SESSION_ID,
      }),
    );
  });

  it('does not fail sign-out if Redis publish rejects', async () => {
    const publish = vi.fn(async () => {
      throw new Error('Redis offline');
    });
    const handlers = createAuthRouteHandlers({
      getHandlers: () => ({
        GET: vi.fn(async () => new Response('ok', { status: 200 })),
        POST: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
      }),
      getRedis: () => ({
        eval: vi.fn(async () => [1, 9, Date.now() + 60_000, 0]),
        publish,
      }),
      readSession: vi.fn(async () => makeActiveSession()),
    });

    const response = await handlers.POST(
      new Request('http://localhost:3000/api/auth/sign-out', { method: 'POST' }),
    );
    expect(response.status).toBe(200);
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
