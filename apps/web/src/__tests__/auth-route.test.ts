import { describe, expect, it, vi } from 'vitest';
import type { RateLimitRedisEvaluator } from '@repo/shared/server';
import { createAuthRouteHandlers } from '@/lib/auth-route-handler';

function createMockSlidingWindowRedis(): RateLimitRedisEvaluator {
  const store = new Map<string, Array<{ score: number; member: string }>>();

  return {
    async eval(_script, _numKeys, ...args) {
      const key = String(args[0]);
      const nowMs = Number(args[1]);
      const windowMs = Number(args[2]);
      const limit = Number(args[3]);
      const member = String(args[4]);

      const cutoff = nowMs - windowMs;
      const entries = (store.get(key) ?? []).filter((e) => e.score > cutoff);

      if (entries.length >= limit) {
        entries.sort((a, b) => a.score - b.score);
        store.set(key, entries);
        const oldestMs = entries[0]?.score ?? nowMs;
        const resetAtMs = oldestMs + windowMs;
        return [0, 0, resetAtMs, Math.max(1000, resetAtMs - nowMs)];
      }

      entries.push({ score: nowMs, member });
      store.set(key, entries);
      return [1, limit - entries.length, nowMs + windowMs, 0];
    },
  };
}

describe('@repo/web rate-limited auth route handler', () => {
  it('throttles brute-force POST /api/auth/sign-in/email with HTTP 429 and Retry-After', async () => {
    const authPostMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const mockRedis = createMockSlidingWindowRedis();

    const { POST } = createAuthRouteHandlers({
      getHandlers: () => ({
        GET: async () => new Response('ok'),
        POST: authPostMock,
      }),
      getRedis: () => mockRedis,
      policies: {
        signIn: { scope: 'auth:signin', limit: 2, windowSeconds: 60, failureMode: 'closed' },
      },
    });

    const makeSignInReq = () =>
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.42' },
      });

    const r1 = await POST(makeSignInReq());
    expect(r1.status).toBe(200);
    expect(r1.headers.get('X-RateLimit-Remaining')).toBe('1');

    const r2 = await POST(makeSignInReq());
    expect(r2.status).toBe(200);
    expect(r2.headers.get('X-RateLimit-Remaining')).toBe('0');

    // 3rd attempt is blocked before Better Auth runs
    const r3 = await POST(makeSignInReq());
    expect(r3.status).toBe(429);
    expect(Number(r3.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(r3.headers.get('X-RateLimit-Limit')).toBe('2');
    expect(r3.headers.get('Cache-Control')).toBe('no-store');
    expect(authPostMock).toHaveBeenCalledTimes(2);
  });

  it('does not throttle sign-out or session-check requests', async () => {
    const authPostMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const evalSpy = vi.fn();

    const { POST } = createAuthRouteHandlers({
      getHandlers: () => ({
        GET: async () => new Response('ok'),
        POST: authPostMock,
      }),
      getRedis: () => ({ eval: evalSpy }),
    });

    const res = await POST(
      new Request('http://localhost:3000/api/auth/sign-out', { method: 'POST' }),
    );
    expect(res.status).toBe(200);
    expect(evalSpy).not.toHaveBeenCalled();
  });
});
