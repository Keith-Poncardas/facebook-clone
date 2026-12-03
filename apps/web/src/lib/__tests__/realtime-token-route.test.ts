import { AppError, LIMITS } from '@repo/shared';
import { verifyRealtimeToken, type RateLimitRedisEvaluator } from '@repo/shared/server';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '../auth-guards';
import { createRealtimeTokenPostHandler } from '../realtime-token-route';

const ORIGIN = 'http://localhost:3000';
const SECRET = 'realtime-test-secret-must-be-at-least-32-chars!!';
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

function makeAllowedRedis(remaining = 29): RateLimitRedisEvaluator {
  return {
    eval: vi.fn(async () => [1, remaining, Date.now() + 60_000, 0]),
  };
}

function makeDeniedRedis(retryAfterMs = 15_000): RateLimitRedisEvaluator {
  return {
    eval: vi.fn(async () => [0, 0, Date.now() + retryAfterMs, retryAfterMs]),
  };
}

function makeRequest(headers: Record<string, string> = { origin: ORIGIN }): Request {
  return new Request(`${ORIGIN}/api/realtime/token`, {
    method: 'POST',
    headers,
  });
}

describe('POST /api/realtime/token', () => {
  it('mints a 60-second HS256 signed token with Cache-Control: no-store and rate-limit headers', async () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    const handler = createRealtimeTokenPostHandler({
      allowedOrigins: [ORIGIN],
      requireSession: vi.fn(async () => makeActiveSession()),
      getRedis: () => makeAllowedRedis(29),
      getTokenSecret: () => SECRET,
      now: () => nowMs,
    });

    const response = await handler(makeRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-ratelimit-limit')).toBe('30');
    expect(response.headers.get('x-ratelimit-remaining')).toBe('29');

    const body = (await response.json()) as {
      token: string;
      expiresAt: string;
      ttlSeconds: number;
      userId: string;
    };
    expect(body.ttlSeconds).toBe(LIMITS.REALTIME_TOKEN_TTL_SECONDS);
    expect(body.expiresAt).toBe('2026-12-02T10:01:00.000Z');
    expect(body.userId).toBe(USER_ID);

    const verified = verifyRealtimeToken(body.token, SECRET, { nowMs: nowMs + 10_000 });
    expect(verified.valid).toBe(true);
    if (verified.valid) {
      expect(verified.claims.sub).toBe(USER_ID);
      expect(verified.claims.sid).toBe(SESSION_ID);
    }
  });

  it('rejects cross-origin requests with HTTP 403 before session check', async () => {
    const requireSession = vi.fn(async () => makeActiveSession());
    const handler = createRealtimeTokenPostHandler({
      allowedOrigins: [ORIGIN],
      requireSession,
      getRedis: () => makeAllowedRedis(),
      getTokenSecret: () => SECRET,
    });

    const response = await handler(makeRequest({ origin: 'https://evil.example.com' }));
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(requireSession).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with HTTP 401', async () => {
    const handler = createRealtimeTokenPostHandler({
      allowedOrigins: [ORIGIN],
      requireSession: vi.fn(async () => {
        throw AppError.unauthorized('Authentication required.');
      }),
      getRedis: () => makeAllowedRedis(),
      getTokenSecret: () => SECRET,
    });

    const response = await handler(makeRequest());
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('returns HTTP 429 with Retry-After when RATE_LIMIT_POLICIES.realtimeToken is exceeded', async () => {
    const handler = createRealtimeTokenPostHandler({
      allowedOrigins: [ORIGIN],
      requireSession: vi.fn(async () => makeActiveSession()),
      getRedis: () => makeDeniedRedis(12_000),
      getTokenSecret: () => SECRET,
    });

    const response = await handler(makeRequest());
    expect(response.status).toBe(429);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThanOrEqual(12);
  });

  it('fails closed with HTTP 503 when Redis is unavailable', async () => {
    const brokenRedis: RateLimitRedisEvaluator = {
      eval: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    };
    const handler = createRealtimeTokenPostHandler({
      allowedOrigins: [ORIGIN],
      requireSession: vi.fn(async () => makeActiveSession()),
      getRedis: () => brokenRedis,
      getTokenSecret: () => SECRET,
    });

    const response = await handler(makeRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
