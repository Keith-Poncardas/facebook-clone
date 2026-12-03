import { z } from 'zod';
import { AppError } from './errors.js';
import { uuidSchema } from './schemas/common.js';

export interface TimestampCursorPayload {
  /** Exact ISO-8601 UTC string (preserving PostgreSQL microsecond precision when supplied). */
  timestampIso: string;
  timestamp: Date;
  id: string;
}

export type UserSearchMatchRank = 0 | 1 | 2;

export interface RankedUserCursorPayload extends TimestampCursorPayload {
  /** Deterministic match-quality tier: 0 = exact username, 1 = prefix, 2 = substring. */
  rank: UserSearchMatchRank;
}

const isoDateTimeSchema = z.string().datetime({ offset: true });

const rawCursorSchema = z
  .object({
    t: isoDateTimeSchema,
    i: uuidSchema,
  })
  .strict();

const rawRankedUserCursorSchema = z
  .object({
    r: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    t: isoDateTimeSchema,
    i: uuidSchema,
  })
  .strict();

function utf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUtf8(encoded: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new Error('Invalid base64url characters');
  }
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLength));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * Encodes a `(timestamp, uuid)` keyset pagination cursor into a browser-safe
 * opaque base64url string. When `timestamp` is already an ISO-8601 string (such
 * as a microsecond-accurate UTC string from PostgreSQL), its exact precision is preserved.
 */
export function encodeTimestampCursor(input: { timestamp: Date | string; id: string }): string {
  let timestampIso: string;
  if (input.timestamp instanceof Date) {
    if (Number.isNaN(input.timestamp.getTime())) {
      throw AppError.badRequest('Invalid timestamp for pagination cursor.');
    }
    timestampIso = input.timestamp.toISOString();
  } else {
    const parsedTs = isoDateTimeSchema.safeParse(input.timestamp);
    if (!parsedTs.success || Number.isNaN(new Date(parsedTs.data).getTime())) {
      throw AppError.badRequest('Invalid timestamp for pagination cursor.');
    }
    timestampIso = parsedTs.data;
  }

  const parsedId = uuidSchema.safeParse(input.id);
  if (!parsedId.success) {
    throw AppError.badRequest('Invalid ID for pagination cursor.');
  }

  return utf8ToBase64Url(
    JSON.stringify({
      t: timestampIso,
      i: parsedId.data,
    }),
  );
}

/**
 * Decodes and strictly validates an opaque keyset pagination cursor.
 * Rejects tampered, truncated, or malformed cursors with HTTP 400 (`AppError.badRequest`).
 */
export function decodeTimestampCursor(cursor: string): TimestampCursorPayload {
  const trimmed = cursor.trim();
  if (trimmed.length === 0 || trimmed.length > 256) {
    throw AppError.badRequest('Invalid pagination cursor.');
  }

  try {
    const decodedJson = base64UrlToUtf8(trimmed);
    const parsedJson: unknown = JSON.parse(decodedJson);
    const validated = rawCursorSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }

    const timestamp = new Date(validated.data.t);
    if (Number.isNaN(timestamp.getTime())) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }

    return {
      timestampIso: validated.data.t,
      timestamp,
      id: validated.data.i,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw AppError.badRequest('Invalid pagination cursor.');
  }
}

/**
 * Encodes a `(rank, timestamp, uuid)` keyset pagination cursor for match-quality
 * ordered user search without `OFFSET`.
 */
export function encodeRankedUserCursor(input: {
  rank: UserSearchMatchRank;
  timestamp: Date | string;
  id: string;
}): string {
  if (input.rank !== 0 && input.rank !== 1 && input.rank !== 2) {
    throw AppError.badRequest('Invalid rank for pagination cursor.');
  }

  let timestampIso: string;
  if (input.timestamp instanceof Date) {
    if (Number.isNaN(input.timestamp.getTime())) {
      throw AppError.badRequest('Invalid timestamp for pagination cursor.');
    }
    timestampIso = input.timestamp.toISOString();
  } else {
    const parsedTs = isoDateTimeSchema.safeParse(input.timestamp);
    if (!parsedTs.success || Number.isNaN(new Date(parsedTs.data).getTime())) {
      throw AppError.badRequest('Invalid timestamp for pagination cursor.');
    }
    timestampIso = parsedTs.data;
  }

  const parsedId = uuidSchema.safeParse(input.id);
  if (!parsedId.success) {
    throw AppError.badRequest('Invalid ID for pagination cursor.');
  }

  return utf8ToBase64Url(
    JSON.stringify({
      r: input.rank,
      t: timestampIso,
      i: parsedId.data,
    }),
  );
}

/**
 * Decodes and strictly validates a ranked-user search keyset pagination cursor.
 * Rejects tampered, truncated, cross-type, or malformed cursors with HTTP 400.
 */
export function decodeRankedUserCursor(cursor: string): RankedUserCursorPayload {
  const trimmed = cursor.trim();
  if (trimmed.length === 0 || trimmed.length > 256) {
    throw AppError.badRequest('Invalid pagination cursor.');
  }

  try {
    const decodedJson = base64UrlToUtf8(trimmed);
    const parsedJson: unknown = JSON.parse(decodedJson);
    const validated = rawRankedUserCursorSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }

    const timestamp = new Date(validated.data.t);
    if (Number.isNaN(timestamp.getTime())) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }

    return {
      rank: validated.data.r,
      timestampIso: validated.data.t,
      timestamp,
      id: validated.data.i,
    };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw AppError.badRequest('Invalid pagination cursor.');
  }
}
