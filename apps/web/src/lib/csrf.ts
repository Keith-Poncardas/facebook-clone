import { AppError } from '@repo/shared';
import { getWebEnv } from './env';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAFE_IP_PATTERN = /^[a-fA-F0-9:.]{2,64}$/;

export type OriginValidationResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_origin' | 'invalid_referer' | 'missing_origin' | 'no_allowed_origins' };

function normalizeHttpOrigin(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.origin || parsed.origin === 'null') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Validates that state-changing HTTP requests originate from an explicitly allowed
 * same-origin URL (exact scheme + host + port match, preventing prefix spoofing).
 */
export function validateRequestOrigin(
  request: Pick<Request, 'method' | 'headers'>,
  allowedOrigins: readonly string[],
): OriginValidationResult {
  const method = request.method.toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return { ok: true };
  }

  const normalizedAllowed = new Set<string>();
  for (const candidate of allowedOrigins) {
    const normalized = normalizeHttpOrigin(candidate);
    if (normalized) {
      normalizedAllowed.add(normalized);
    }
  }

  if (normalizedAllowed.size === 0) {
    return { ok: false, reason: 'no_allowed_origins' };
  }

  const rawOrigin = request.headers.get('origin');
  if (rawOrigin !== null) {
    const normalizedOrigin = normalizeHttpOrigin(rawOrigin);
    if (!normalizedOrigin || !normalizedAllowed.has(normalizedOrigin)) {
      return { ok: false, reason: 'invalid_origin' };
    }
    return { ok: true };
  }

  // Fallback to Referer only when Origin header is absent.
  const rawReferer = request.headers.get('referer');
  if (rawReferer !== null) {
    const normalizedReferer = normalizeHttpOrigin(rawReferer);
    if (!normalizedReferer || !normalizedAllowed.has(normalizedReferer)) {
      return { ok: false, reason: 'invalid_referer' };
    }
    return { ok: true };
  }

  return { ok: false, reason: 'missing_origin' };
}

/**
 * Enforces same-origin CSRF validation for Route Handlers and Server Actions,
 * throwing a 403 AppError on rejection.
 */
export function assertSameOrigin(
  request: Pick<Request, 'method' | 'headers'>,
  allowedOrigins?: readonly string[],
): void {
  const origins = allowedOrigins ?? [getWebEnv().NEXT_PUBLIC_APP_URL];
  const result = validateRequestOrigin(request, origins);

  if (!result.ok) {
    throw AppError.forbidden('Cross-origin request rejected.');
  }
}

/**
 * Extracts the client IP address from trusted reverse-proxy headers (Vercel / Node),
 * returning `'unknown'` when absent or malformed.
 */
export function getClientIp(request: Pick<Request, 'headers'>): string {
  const forwardedFor = request.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const firstHop = forwardedFor.split(',')[0]?.trim();
    if (firstHop && SAFE_IP_PATTERN.test(firstHop)) {
      return firstHop;
    }
  }

  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp && SAFE_IP_PATTERN.test(realIp)) {
    return realIp;
  }

  return 'unknown';
}
