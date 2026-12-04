import { randomBytes } from 'node:crypto';
import { AppError } from '../errors.js';
import { REDIS_KEYS } from '../redis-keys.js';
import { createLogger, type Logger } from './logger.js';

export type RateLimitFailureMode = 'closed' | 'open';

export interface RateLimitPolicy {
  scope: string;
  limit: number;
  windowSeconds: number;
  failureMode?: RateLimitFailureMode;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Unix epoch timestamp in seconds when the next slot opens / window resets. */
  resetAt: number;
  /** Positive integer seconds to wait before retrying when `allowed === false` (0 when allowed). */
  retryAfterSeconds: number;
  /** True only when Redis failed and the policy was configured with `failureMode: 'open'`. */
  degraded?: boolean;
}

export interface RateLimitRedisEvaluator {
  eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
}

export interface CheckRateLimitOptions {
  now?: () => number;
  logger?: Logger;
  keyPrefix?: string;
}

/**
 * Atomic Redis Lua sliding-window log script over a sorted set.
 * Prunes expired hits, checks cardinality against `limit`, and only inserts
 * a new hit when allowed so denied requests cannot extend throttle windows.
 */
export const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local nowMs = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', nowMs - windowMs)
local count = redis.call('ZCARD', key)

if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestMs = tonumber(oldest[2]) or nowMs
  local resetAtMs = oldestMs + windowMs
  local retryAfterMs = resetAtMs - nowMs
  if retryAfterMs < 1000 then
    retryAfterMs = 1000
  end
  return {0, 0, resetAtMs, retryAfterMs}
end

redis.call('ZADD', key, nowMs, member)
redis.call('PEXPIRE', key, windowMs)

local remaining = limit - count - 1
local resetAtMs = nowMs + windowMs
return {1, remaining, resetAtMs, 0}
`.trim();

/**
 * Standard per-endpoint rate-limiting policies aligned with
 * docs/context/project-context.md Section 7.1 and docs/database/architecture.md Section 2.7.
 */
export const RATE_LIMIT_POLICIES = {
  authSignIn: {
    scope: 'auth:signin',
    limit: 10,
    windowSeconds: 15 * 60,
    failureMode: 'closed',
  },
  authSignUp: {
    scope: 'auth:signup',
    limit: 5,
    windowSeconds: 15 * 60,
    failureMode: 'closed',
  },
  uploads: {
    scope: 'uploads',
    limit: 20,
    windowSeconds: 10 * 60,
    failureMode: 'closed',
  },
  postsCreate: {
    scope: 'posts:create',
    limit: 20,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  storiesCreate: {
    scope: 'stories:create',
    limit: 15,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  storyHeartsToggle: {
    scope: 'stories:hearts',
    limit: 120,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  storyRepliesSend: {
    scope: 'stories:replies',
    limit: 60,
    windowSeconds: 60,
    failureMode: 'open',
  },
  postLikesToggle: {
    scope: 'posts:likes',
    limit: 120,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  commentsCreate: {
    scope: 'comments:create',
    limit: 40,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  commentLikesToggle: {
    scope: 'comments:likes',
    limit: 120,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  friendRequests: {
    scope: 'friend:requests',
    limit: 30,
    windowSeconds: 60 * 60,
    failureMode: 'open',
  },
  followsToggle: {
    scope: 'follows:toggle',
    limit: 60,
    windowSeconds: 10 * 60,
    failureMode: 'open',
  },
  messagesSend: {
    scope: 'messages:send',
    limit: 60,
    windowSeconds: 60,
    failureMode: 'open',
  },
  usernameChange: {
    scope: 'username:change',
    limit: 5,
    windowSeconds: 60 * 60,
    failureMode: 'closed',
  },
  realtimeToken: {
    scope: 'realtime:token',
    limit: 30,
    windowSeconds: 60,
    failureMode: 'closed',
  },
  search: {
    scope: 'search',
    limit: 60,
    windowSeconds: 60,
    failureMode: 'open',
  },
} as const satisfies Record<string, RateLimitPolicy>;

export function buildRateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(Math.max(0, result.remaining)),
    'X-RateLimit-Reset': String(result.resetAt),
  };

  if (!result.allowed) {
    headers['Retry-After'] = String(Math.max(1, Math.ceil(result.retryAfterSeconds)));
  }

  return headers;
}

function validatePolicy(policy: RateLimitPolicy): void {
  if (!policy.scope || policy.scope.trim().length === 0) {
    throw new Error('Rate limit policy scope must be a non-empty string');
  }
  if (!Number.isInteger(policy.limit) || policy.limit < 1) {
    throw new Error('Rate limit policy limit must be a positive integer');
  }
  if (!Number.isInteger(policy.windowSeconds) || policy.windowSeconds < 1) {
    throw new Error('Rate limit policy windowSeconds must be a positive integer');
  }
}

export async function checkRateLimit(
  redis: RateLimitRedisEvaluator,
  policy: RateLimitPolicy,
  identifier: string,
  options: CheckRateLimitOptions = {},
): Promise<RateLimitResult> {
  validatePolicy(policy);

  const normalizedIdentifier = identifier.trim() || 'anonymous';
  const baseKey = REDIS_KEYS.rateLimit(policy.scope, normalizedIdentifier);
  const key = options.keyPrefix ? `${options.keyPrefix}${baseKey}` : baseKey;
  const nowMs = (options.now ?? Date.now)();
  const windowMs = policy.windowSeconds * 1000;
  const member = `${nowMs}:${randomBytes(6).toString('hex')}`;
  const failureMode: RateLimitFailureMode = policy.failureMode ?? 'closed';
  const logger = options.logger ?? createLogger('rate-limiter');

  try {
    const raw = await redis.eval(
      SLIDING_WINDOW_LUA,
      1,
      key,
      nowMs,
      windowMs,
      policy.limit,
      member,
    );

    if (!Array.isArray(raw) || raw.length < 4) {
      throw new Error('Unexpected Redis rate limiter script response');
    }

    const allowedFlag = Number(raw[0]);
    const remaining = Math.max(0, Number(raw[1]));
    const resetAtMs = Number(raw[2]);
    const retryAfterMs = Number(raw[3]);

    const allowed = allowedFlag === 1;
    const resetAt = Math.ceil(resetAtMs / 1000);
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil(retryAfterMs / 1000));

    return {
      allowed,
      limit: policy.limit,
      remaining,
      resetAt,
      retryAfterSeconds,
    };
  } catch (error) {
    if (failureMode === 'open') {
      logger.warn('Redis rate limiter unavailable; failing open per policy', {
        scope: policy.scope,
        error,
      });
      return {
        allowed: true,
        limit: policy.limit,
        remaining: policy.limit,
        resetAt: Math.ceil((nowMs + windowMs) / 1000),
        retryAfterSeconds: 0,
        degraded: true,
      };
    }

    logger.error('Redis rate limiter unavailable; failing closed per policy', {
      scope: policy.scope,
      error,
    });
    throw AppError.serviceUnavailable(
      'Rate limiting service is temporarily unavailable. Please try again later.',
    );
  }
}

export function createRateLimiter(
  redis: RateLimitRedisEvaluator,
  defaultOptions: CheckRateLimitOptions = {},
) {
  return {
    check(
      policy: RateLimitPolicy,
      identifier: string,
      overrideOptions?: CheckRateLimitOptions,
    ): Promise<RateLimitResult> {
      return checkRateLimit(redis, policy, identifier, {
        ...defaultOptions,
        ...overrideOptions,
      });
    },
  };
}
