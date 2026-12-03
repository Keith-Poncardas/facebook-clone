import { z } from 'zod';
import { formatZodEnvError } from '../env.js';
import { redactUrlCredentials } from './logger.js';

const redisUrlSchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === 'redis:' || parsed.protocol === 'rediss:') &&
          parsed.hostname.length > 0
        );
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid redis:// or rediss:// URL' },
  );

export const redisEnvSchema = z.object({
  REDIS_URL: redisUrlSchema,
});

export type RedisEnv = z.infer<typeof redisEnvSchema>;

/**
 * Pure parser for Redis environment configuration.
 * Throws a secret-free formatted error when REDIS_URL is missing or invalid.
 */
export function parseRedisEnv(rawEnv: Record<string, string | undefined>): RedisEnv {
  const result = redisEnvSchema.safeParse({
    REDIS_URL: rawEnv.REDIS_URL,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/shared:redis', result.error));
  }

  return result.data;
}

export function getRedisEnv(): RedisEnv {
  return parseRedisEnv(process.env);
}

export function isTlsRedisUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'rediss:';
  } catch {
    return false;
  }
}

export function redactRedisUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      return redactUrlCredentials(url);
    }
    return url;
  } catch {
    return redactUrlCredentials(url);
  }
}
