import { NextResponse } from 'next/server';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  type CheckRateLimitOptions,
  getRealtimeTokenEnv,
  getRedisClient,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
  type RateLimitRedisEvaluator,
  signRealtimeToken,
} from '@repo/shared/server';
import { createRateLimitResponse, handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';

export interface RealtimeTokenRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getRedis?: () => RateLimitRedisEvaluator;
  getTokenSecret?: () => string;
  allowedOrigins?: readonly string[];
  rateLimitPolicy?: RateLimitPolicy;
  rateLimitOptions?: CheckRateLimitOptions;
  now?: () => number;
}

export function createRealtimeTokenPostHandler(deps: RealtimeTokenRouteDeps = {}) {
  const resolveSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const resolveRedis = deps.getRedis ?? (() => getRedisClient());
  const resolveSecret = deps.getTokenSecret ?? (() => getRealtimeTokenEnv().REALTIME_TOKEN_SECRET);
  const policy = deps.rateLimitPolicy ?? RATE_LIMIT_POLICIES.realtimeToken;

  return async function POST(request: Request): Promise<Response> {
    try {
      assertSameOrigin(request, deps.allowedOrigins);
      const active = await resolveSession(request.headers);

      const rateLimitResult = await checkRateLimit(
        resolveRedis(),
        policy,
        active.user.id,
        deps.rateLimitOptions,
      );

      if (!rateLimitResult.allowed) {
        return createRateLimitResponse(rateLimitResult);
      }

      const signed = signRealtimeToken(
        {
          userId: active.user.id,
          sessionId: active.session.id,
        },
        resolveSecret(),
        deps.now ? { nowMs: deps.now() } : undefined,
      );

      return NextResponse.json(
        {
          token: signed.token,
          expiresAt: signed.expiresAt,
          ttlSeconds: signed.ttlSeconds,
          userId: active.user.id,
        },
        {
          status: 200,
          headers: {
            'Cache-Control': 'no-store',
            ...buildRateLimitHeaders(rateLimitResult),
          },
        },
      );
    } catch (error) {
      return handleApiError(error, { route: '/api/realtime/token', method: 'POST' });
    }
  };
}
