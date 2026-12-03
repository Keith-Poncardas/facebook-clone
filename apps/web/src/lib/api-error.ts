import { NextResponse } from 'next/server';
import { AppError, sanitizeError } from '@repo/shared';
import {
  buildRateLimitHeaders,
  createLogger,
  type Logger,
  type RateLimitResult,
} from '@repo/shared/server';

const defaultApiLogger = createLogger('web-api');

export interface ApiErrorContext {
  route?: string;
  method?: string;
  requestId?: string;
  logger?: Logger;
}

/**
 * Converts any error into a consistent, sanitized NextResponse JSON payload
 * with `Cache-Control: no-store` and zero internal stack/SQL leakage.
 */
export function createErrorResponse(
  error: unknown,
  extraHeaders?: Record<string, string>,
): NextResponse {
  const sanitized = sanitizeError(error);
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    ...(sanitized.headers ?? {}),
    ...(extraHeaders ?? {}),
  };

  return NextResponse.json(sanitized.body, {
    status: sanitized.statusCode,
    headers,
  });
}

/**
 * Builds an HTTP 429 Too Many Requests response with `Retry-After` and
 * `X-RateLimit-*` headers from a denied sliding-window rate-limit result.
 */
export function createRateLimitResponse(result: RateLimitResult): NextResponse {
  const rateLimitHeaders = buildRateLimitHeaders(result);
  const appError = AppError.rateLimited(result.retryAfterSeconds, rateLimitHeaders);
  return createErrorResponse(appError);
}

/**
 * Centralized Route Handler error boundary: logs structured redacted diagnostics
 * server-side and returns a sanitized JSON response to the client.
 */
export function handleApiError(error: unknown, context: ApiErrorContext = {}): NextResponse {
  const sanitized = sanitizeError(error);
  const logger = context.logger ?? defaultApiLogger;
  const meta: Record<string, unknown> = {
    statusCode: sanitized.statusCode,
    code: sanitized.body.error.code,
    ...(context.route ? { route: context.route } : {}),
    ...(context.method ? { method: context.method } : {}),
    ...(context.requestId ? { requestId: context.requestId } : {}),
  };

  if (sanitized.statusCode >= 500) {
    logger.error('Unhandled API route error', {
      ...meta,
      error,
    });
  } else {
    logger.warn('API request rejected', meta);
  }

  return createErrorResponse(error);
}
