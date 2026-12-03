import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { formatZodEnvError } from '../env.js';

export const REALTIME_TOKEN_ISSUER = 'socialbook-web' as const;
export const REALTIME_TOKEN_AUDIENCE = 'socialbook-realtime' as const;
export const REALTIME_TOKEN_MIN_SECRET_LENGTH = 32;
export const REALTIME_TOKEN_MAX_BYTES = 1024;
export const REALTIME_TOKEN_CLOCK_SKEW_SECONDS = 5;

const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;

const tokenHeaderSchema = z.object({
  alg: z.literal('HS256'),
  typ: z.literal('JWT'),
});

const tokenClaimsSchema = z.object({
  sub: z.string().uuid(),
  sid: z.string().uuid(),
  iss: z.literal(REALTIME_TOKEN_ISSUER),
  aud: z.literal(REALTIME_TOKEN_AUDIENCE),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
});

export type RealtimeTokenClaims = z.infer<typeof tokenClaimsSchema>;

export interface SignRealtimeTokenInput {
  userId: string;
  sessionId: string;
}

export interface SignRealtimeTokenOptions {
  nowMs?: number;
  ttlSeconds?: number;
}

export interface SignedRealtimeToken {
  token: string;
  expiresAt: string;
  ttlSeconds: number;
  claims: RealtimeTokenClaims;
}

export type RealtimeTokenInvalidReason =
  | 'malformed'
  | 'invalid_signature'
  | 'expired'
  | 'invalid_claims';

export type VerifyRealtimeTokenResult =
  | { valid: true; claims: RealtimeTokenClaims }
  | { valid: false; reason: RealtimeTokenInvalidReason };

export const realtimeTokenEnvSchema = z.object({
  REALTIME_TOKEN_SECRET: z
    .string()
    .trim()
    .min(
      REALTIME_TOKEN_MIN_SECRET_LENGTH,
      `Must be at least ${REALTIME_TOKEN_MIN_SECRET_LENGTH} characters`,
    ),
});

export type RealtimeTokenEnv = z.infer<typeof realtimeTokenEnvSchema>;

export function parseRealtimeTokenEnv(
  rawEnv: Record<string, string | undefined>,
): RealtimeTokenEnv {
  const result = realtimeTokenEnvSchema.safeParse({
    REALTIME_TOKEN_SECRET: rawEnv.REALTIME_TOKEN_SECRET,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/shared:realtime-token', result.error));
  }

  return result.data;
}

export function getRealtimeTokenEnv(): RealtimeTokenEnv {
  return parseRealtimeTokenEnv(process.env);
}

function encodeBase64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeBase64UrlJson(segment: string): { ok: true; value: unknown } | { ok: false } {
  if (!BASE64URL_SEGMENT_REGEX.test(segment)) {
    return { ok: false };
  }
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function computeHmacSignature(signingInput: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(signingInput, 'utf8').digest();
}

const signInputSchema = z.object({
  userId: z.string().uuid(),
  sessionId: z.string().uuid(),
});

/**
 * Mints a compact, stateless HS256 signed WebSocket auth token with a max 60s TTL.
 */
export function signRealtimeToken(
  input: SignRealtimeTokenInput,
  secret: string,
  options: SignRealtimeTokenOptions = {},
): SignedRealtimeToken {
  const normalizedSecret = secret.trim();
  if (normalizedSecret.length < REALTIME_TOKEN_MIN_SECRET_LENGTH) {
    throw new Error(
      `REALTIME_TOKEN_SECRET must be at least ${REALTIME_TOKEN_MIN_SECRET_LENGTH} characters.`,
    );
  }

  const parsedInput = signInputSchema.parse(input);
  const ttlSeconds = options.ttlSeconds ?? LIMITS.REALTIME_TOKEN_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > LIMITS.REALTIME_TOKEN_TTL_SECONDS
  ) {
    throw new Error(
      `Realtime token TTL must be an integer between 1 and ${LIMITS.REALTIME_TOKEN_TTL_SECONDS} seconds.`,
    );
  }

  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const expSeconds = nowSeconds + ttlSeconds;

  const claims: RealtimeTokenClaims = {
    sub: parsedInput.userId,
    sid: parsedInput.sessionId,
    iss: REALTIME_TOKEN_ISSUER,
    aud: REALTIME_TOKEN_AUDIENCE,
    iat: nowSeconds,
    exp: expSeconds,
  };

  const headerSegment = encodeBase64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const payloadSegment = encodeBase64UrlJson(claims);
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signatureSegment = computeHmacSignature(signingInput, normalizedSecret).toString(
    'base64url',
  );

  return {
    token: `${signingInput}.${signatureSegment}`,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
    ttlSeconds,
    claims,
  };
}

/**
 * Statelessly verifies an HS256 realtime auth token using constant-time HMAC comparison,
 * algorithm pinning, Zod claim validation, expiry check, and max-TTL enforcement.
 */
export function verifyRealtimeToken(
  token: unknown,
  secret: string,
  options: { nowMs?: number } = {},
): VerifyRealtimeTokenResult {
  const normalizedSecret = secret.trim();
  if (normalizedSecret.length < REALTIME_TOKEN_MIN_SECRET_LENGTH) {
    return { valid: false, reason: 'invalid_signature' };
  }

  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    Buffer.byteLength(token, 'utf8') > REALTIME_TOKEN_MAX_BYTES
  ) {
    return { valid: false, reason: 'malformed' };
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    return { valid: false, reason: 'malformed' };
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments as [string, string, string];
  if (
    !BASE64URL_SEGMENT_REGEX.test(headerSegment) ||
    !BASE64URL_SEGMENT_REGEX.test(payloadSegment) ||
    !BASE64URL_SEGMENT_REGEX.test(signatureSegment)
  ) {
    return { valid: false, reason: 'malformed' };
  }

  // Verify HMAC signature before trusting decoded claims
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = computeHmacSignature(signingInput, normalizedSecret);
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(signatureSegment, 'base64url');
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const decodedHeader = decodeBase64UrlJson(headerSegment);
  if (!decodedHeader.ok || !tokenHeaderSchema.safeParse(decodedHeader.value).success) {
    return { valid: false, reason: 'malformed' };
  }

  const decodedPayload = decodeBase64UrlJson(payloadSegment);
  if (!decodedPayload.ok) {
    return { valid: false, reason: 'malformed' };
  }

  const parsedClaims = tokenClaimsSchema.safeParse(decodedPayload.value);
  if (!parsedClaims.success) {
    return { valid: false, reason: 'invalid_claims' };
  }

  const claims = parsedClaims.data;
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);

  if (claims.exp <= claims.iat) {
    return { valid: false, reason: 'invalid_claims' };
  }

  if (
    claims.exp - claims.iat >
    LIMITS.REALTIME_TOKEN_TTL_SECONDS + REALTIME_TOKEN_CLOCK_SKEW_SECONDS
  ) {
    return { valid: false, reason: 'invalid_claims' };
  }

  if (claims.iat > nowSeconds + REALTIME_TOKEN_CLOCK_SKEW_SECONDS) {
    return { valid: false, reason: 'invalid_claims' };
  }

  if (nowSeconds >= claims.exp) {
    return { valid: false, reason: 'expired' };
  }

  return { valid: true, claims };
}
