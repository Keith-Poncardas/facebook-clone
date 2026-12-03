import { describe, expect, it } from 'vitest';
import { AppError, ERROR_CODES } from '../errors.js';
import { createLogger } from '../server/logger.js';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  createRateLimiter,
  RATE_LIMIT_POLICIES,
  type RateLimitRedisEvaluator,
} from '../server/rate-limiter.js';

/**
 * In-memory sorted-set evaluator mirroring SLIDING_WINDOW_LUA semantics exactly
 * so unit tests verify sliding-window thresholds, Retry-After math, and expiry
 * deterministically without requiring a live Redis server.
 */
function createMockSlidingWindowRedis(): RateLimitRedisEvaluator & { keys: Set<string> } {
  const store = new Map<string, Array<{ score: number; member: string }>>();
  const keys = new Set<string>();

  return {
    keys,
    async eval(_script, _numKeys, ...args) {
      const key = String(args[0]);
      const nowMs = Number(args[1]);
      const windowMs = Number(args[2]);
      const limit = Number(args[3]);
      const member = String(args[4]);

      keys.add(key);
      const cutoff = nowMs - windowMs;
      const entries = (store.get(key) ?? []).filter((entry) => entry.score > cutoff);

      if (entries.length >= limit) {
        entries.sort((a, b) => a.score - b.score);
        store.set(key, entries);
        const oldestMs = entries[0]?.score ?? nowMs;
        const resetAtMs = oldestMs + windowMs;
        const retryAfterMs = Math.max(1000, resetAtMs - nowMs);
        return [0, 0, resetAtMs, retryAfterMs];
      }

      entries.push({ score: nowMs, member });
      store.set(key, entries);
      const remaining = limit - entries.length;
      return [1, remaining, nowMs + windowMs, 0];
    },
  };
}

describe('@repo/shared/server sliding-window rate limiter', () => {
  it('allows up to limit, denies overflow with Retry-After, and resets after window elapses', async () => {
    const mockRedis = createMockSlidingWindowRedis();
    let currentTimeMs = 1_700_000_000_000;
    const limiter = createRateLimiter(mockRedis, { now: () => currentTimeMs });

    const policy = {
      scope: 'auth:signin',
      limit: 3,
      windowSeconds: 60,
      failureMode: 'closed' as const,
    };

    const r1 = await limiter.check(policy, '203.0.113.10');
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(2);
    expect(buildRateLimitHeaders(r1)['Retry-After']).toBeUndefined();

    currentTimeMs += 5_000;
    const r2 = await limiter.check(policy, '203.0.113.10');
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(1);

    currentTimeMs += 5_000;
    const r3 = await limiter.check(policy, '203.0.113.10');
    expect(r3.allowed).toBe(true);
    expect(r3.remaining).toBe(0);

    // 4th request at +15s is denied; oldest hit was at t=0 so Retry-After = 45s
    currentTimeMs += 5_000;
    const r4 = await limiter.check(policy, '203.0.113.10');
    expect(r4.allowed).toBe(false);
    expect(r4.remaining).toBe(0);
    expect(r4.retryAfterSeconds).toBe(45);

    const deniedHeaders = buildRateLimitHeaders(r4);
    expect(deniedHeaders['X-RateLimit-Limit']).toBe('3');
    expect(deniedHeaders['X-RateLimit-Remaining']).toBe('0');
    expect(deniedHeaders['Retry-After']).toBe('45');

    // Another user/IP is unaffected
    const otherUser = await limiter.check(policy, '203.0.113.99');
    expect(otherUser.allowed).toBe(true);
    expect(otherUser.remaining).toBe(2);

    // Advance past t=60s so the first hit expires; slot reopens cleanly
    currentTimeMs = 1_700_000_000_000 + 60_001;
    const r5 = await limiter.check(policy, '203.0.113.10');
    expect(r5.allowed).toBe(true);
    expect(r5.remaining).toBe(0);
  });

  it('normalizes identifiers safely and provides preset policies', async () => {
    const mockRedis = createMockSlidingWindowRedis();
    await checkRateLimit(mockRedis, RATE_LIMIT_POLICIES.uploads, 'user:123:admin');
    expect(Array.from(mockRedis.keys)[0]).toBe('rl:uploads:user%3A123%3Aadmin');
    expect(RATE_LIMIT_POLICIES.authSignIn.failureMode).toBe('closed');
    expect(RATE_LIMIT_POLICIES.messagesSend.limit).toBeGreaterThan(0);
  });

  it('honors closed vs open failureMode when Redis throws', async () => {
    const failingRedis: RateLimitRedisEvaluator = {
      async eval() {
        throw new Error('ECONNREFUSED redis://:secret@localhost:6379');
      },
    };
    const logs: string[] = [];
    const logger = createLogger('test-rl', { write: (line) => logs.push(line) });

    // Closed failureMode throws sanitized 503 AppError
    let caught: unknown;
    try {
      await checkRateLimit(
        failingRedis,
        { scope: 'auth:signin', limit: 5, windowSeconds: 60, failureMode: 'closed' },
        '127.0.0.1',
        { logger },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(503);
    expect((caught as AppError).code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);

    // Open failureMode degrades gracefully
    const openResult = await checkRateLimit(
      failingRedis,
      { scope: 'posts:create', limit: 5, windowSeconds: 60, failureMode: 'open' },
      '127.0.0.1',
      { logger },
    );
    expect(openResult.allowed).toBe(true);
    expect(openResult.degraded).toBe(true);
    expect(logs.join('\n')).not.toContain(':secret@');
  });
});
