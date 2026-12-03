import { REDIS_CHANNELS } from '@repo/shared';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  type CheckRateLimitOptions,
  createLogger,
  getRedisClient,
  type Logger,
  publishRealtimeEvent,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
  type RateLimitRedisEvaluator,
  type RedisPublisherLike,
} from '@repo/shared/server';
import { toNextJsHandler } from 'better-auth/next-js';
import { createRateLimitResponse, handleApiError } from './api-error';
import { getAuth } from './auth';
import { type ActiveSession, readSessionFromHeaders } from './auth-guards';
import { getClientIp } from './csrf';

export interface AuthRouteHandlerDeps {
  getHandlers?: () => {
    GET: (request: Request) => Promise<Response>;
    POST: (request: Request) => Promise<Response>;
  };
  getRedis?: () => RateLimitRedisEvaluator & Partial<RedisPublisherLike>;
  readSession?: (headers: Headers) => Promise<ActiveSession | null>;
  rateLimitOptions?: CheckRateLimitOptions;
  logger?: Logger;
  policies?: {
    signIn?: RateLimitPolicy;
    signUp?: RateLimitPolicy;
  };
}

function isSignOutPathname(pathname: string): boolean {
  return pathname.replace(/\/+$/, '').endsWith('/sign-out');
}

function resolveAuthRateLimitPolicy(
  pathname: string,
  policies?: AuthRouteHandlerDeps['policies'],
): RateLimitPolicy | null {
  const normalized = pathname.replace(/\/+$/, '');

  if (normalized.endsWith('/sign-in/email')) {
    return policies?.signIn ?? RATE_LIMIT_POLICIES.authSignIn;
  }

  if (normalized.endsWith('/sign-up/email')) {
    return policies?.signUp ?? RATE_LIMIT_POLICIES.authSignUp;
  }

  return null;
}

function attachHeaders(response: Response, extraHeaders: Record<string, string>): Response {
  const nextHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(extraHeaders)) {
    nextHeaders.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
}

/**
 * Creates Better Auth GET/POST route handlers wrapped with Redis sliding-window
 * brute-force rate limiting and centralized sanitized error handling.
 */
export function createAuthRouteHandlers(deps: AuthRouteHandlerDeps = {}) {
  const resolveHandlers =
    deps.getHandlers ?? (() => toNextJsHandler(getAuth()));
  const resolveRedis = deps.getRedis ?? (() => getRedisClient());
  const resolveSession =
    deps.readSession ?? ((headers) => readSessionFromHeaders(headers));
  const logger = deps.logger ?? createLogger('auth-route');

  async function GET(request: Request): Promise<Response> {
    try {
      const { GET: authGet } = resolveHandlers();
      return await authGet(request);
    } catch (error) {
      return handleApiError(error, { route: '/api/auth', method: 'GET' });
    }
  }

  async function POST(request: Request): Promise<Response> {
    try {
      const pathname = new URL(request.url).pathname;
      const policy = resolveAuthRateLimitPolicy(pathname, deps.policies);
      let rateLimitHeaders: Record<string, string> | undefined;

      if (policy) {
        const result = await checkRateLimit(
          resolveRedis(),
          policy,
          getClientIp(request),
          deps.rateLimitOptions,
        );

        if (!result.allowed) {
          return createRateLimitResponse(result);
        }

        rateLimitHeaders = buildRateLimitHeaders(result);
      }

      // Capture active session before sign-out so we can force-disconnect realtime sockets
      let signOutSession: ActiveSession | null = null;
      if (isSignOutPathname(pathname)) {
        try {
          signOutSession = await resolveSession(request.headers);
        } catch (error) {
          logger.warn('Could not read session prior to sign-out disconnect broadcast', {
            error,
          });
        }
      }

      const { POST: authPost } = resolveHandlers();
      const response = await authPost(request);

      if (signOutSession && response.ok) {
        const redis = resolveRedis();
        if (typeof redis.publish === 'function') {
          await publishRealtimeEvent(
            redis as RedisPublisherLike,
            REDIS_CHANNELS.CONTROL_DISCONNECT,
            {
              userId: signOutSession.user.id,
              sessionId: signOutSession.session.id,
              reason: 'session_revoked',
            },
          ).catch((error) => {
            logger.warn('Best-effort rt:control:disconnect publish failed on sign-out', {
              error,
            });
          });
        }
      }

      if (rateLimitHeaders) {
        return attachHeaders(response, rateLimitHeaders);
      }

      return response;
    } catch (error) {
      return handleApiError(error, { route: '/api/auth', method: 'POST' });
    }
  }

  return { GET, POST };
}
