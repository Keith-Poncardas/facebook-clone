import { formatZodEnvError, NODE_ENV_VALUES } from '@repo/shared';
import { REALTIME_TOKEN_MIN_SECRET_LENGTH } from '@repo/shared/server';
import { z } from 'zod';

function parseNormalizedOrigins(raw: string): string[] | null {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    return null;
  }

  const normalized: string[] = [];
  for (const part of parts) {
    if (part === '*' || part.includes('*')) {
      return null;
    }
    try {
      const parsed = new URL(part);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (!parsed.origin || parsed.origin === 'null') {
        return null;
      }
      if (!normalized.includes(parsed.origin)) {
        normalized.push(parsed.origin);
      }
    } catch {
      return null;
    }
  }

  return normalized;
}

function createProtocolUrlSchema(allowedProtocols: readonly string[], message: string) {
  return z
    .string()
    .trim()
    .min(1, 'Required')
    .refine(
      (value) => {
        try {
          const parsed = new URL(value);
          return allowedProtocols.includes(parsed.protocol);
        } catch {
          return false;
        }
      },
      { message },
    );
}

const corsOriginSchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine((value) => parseNormalizedOrigins(value) !== null, {
    message: 'Must be one or more comma-separated valid http(s) origins (wildcards disallowed)',
  });

const realtimePortSchema = z
  .union([z.string(), z.number()])
  .optional()
  .default('4000')
  .transform((value) => (typeof value === 'string' ? value.trim() : String(value)))
  .refine((value) => /^\d+$/.test(value), {
    message: 'Must be an integer port between 1 and 65535',
  })
  .transform((value) => Number.parseInt(value, 10))
  .refine((port) => port >= 1 && port <= 65535, {
    message: 'Must be an integer port between 1 and 65535',
  });

export const realtimeEnvSchema = z.object({
  NODE_ENV: z.enum(NODE_ENV_VALUES).default('development'),
  REALTIME_PORT: realtimePortSchema,
  REALTIME_CORS_ORIGIN: corsOriginSchema,
  REALTIME_TOKEN_SECRET: z
    .string()
    .trim()
    .min(
      REALTIME_TOKEN_MIN_SECRET_LENGTH,
      `Must be at least ${REALTIME_TOKEN_MIN_SECRET_LENGTH} characters`,
    ),
  REDIS_URL: createProtocolUrlSchema(
    ['redis:', 'rediss:'],
    'Must be a valid redis:// or rediss:// URL',
  ),
  DATABASE_URL: createProtocolUrlSchema(
    ['postgres:', 'postgresql:'],
    'Must be a valid postgres:// or postgresql:// URL',
  ),
});

export interface RealtimeEnv extends z.infer<typeof realtimeEnvSchema> {
  REALTIME_CORS_ORIGINS: string[];
}

/**
 * Normalizes a comma-separated CORS origin string into exact `URL.origin` strings.
 */
export function normalizeCorsOrigins(raw: string): string[] {
  const parsed = parseNormalizedOrigins(raw);
  if (!parsed) {
    throw new Error('Invalid REALTIME_CORS_ORIGIN value.');
  }
  return parsed;
}

/**
 * Pure parser for realtime environment configuration.
 * Throws a formatted, secret-free error if any required variable is missing or invalid.
 */
export function parseRealtimeEnv(rawEnv: Record<string, string | undefined>): RealtimeEnv {
  const result = realtimeEnvSchema.safeParse({
    NODE_ENV: rawEnv.NODE_ENV || undefined,
    REALTIME_PORT: rawEnv.REALTIME_PORT || rawEnv.PORT || undefined,
    REALTIME_CORS_ORIGIN: rawEnv.REALTIME_CORS_ORIGIN,
    REALTIME_TOKEN_SECRET: rawEnv.REALTIME_TOKEN_SECRET,
    REDIS_URL: rawEnv.REDIS_URL,
    DATABASE_URL: rawEnv.DATABASE_URL,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/realtime', result.error));
  }

  return {
    ...result.data,
    REALTIME_CORS_ORIGINS: normalizeCorsOrigins(result.data.REALTIME_CORS_ORIGIN),
  };
}

export function getRealtimeEnv(): RealtimeEnv {
  return parseRealtimeEnv(process.env);
}
