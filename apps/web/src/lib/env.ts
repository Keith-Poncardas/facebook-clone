import { formatZodEnvError, NODE_ENV_VALUES } from '@repo/shared';
import { z } from 'zod';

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

export const webServerEnvSchema = z.object({
  NODE_ENV: z.enum(NODE_ENV_VALUES).default('development'),
});

export const webPublicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: createProtocolUrlSchema(
    ['http:', 'https:'],
    'Must be a valid http(s) URL',
  ),
  NEXT_PUBLIC_REALTIME_URL: createProtocolUrlSchema(
    ['http:', 'https:', 'ws:', 'wss:'],
    'Must be a valid http(s) or ws(s) URL',
  ),
});

export const webEnvSchema = webServerEnvSchema.merge(webPublicEnvSchema);

export type WebServerEnv = z.infer<typeof webServerEnvSchema>;
export type WebPublicEnv = z.infer<typeof webPublicEnvSchema>;
export type WebEnv = z.infer<typeof webEnvSchema>;

/**
 * Pure parser for apps/web environment configuration.
 * Validates foundational server and NEXT_PUBLIC_* variables and throws a
 * secret-free formatted error when any required variable is missing or invalid.
 */
export function parseWebEnv(rawEnv: Record<string, string | undefined>): WebEnv {
  const result = webEnvSchema.safeParse({
    NODE_ENV: rawEnv.NODE_ENV || undefined,
    NEXT_PUBLIC_APP_URL: rawEnv.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_REALTIME_URL: rawEnv.NEXT_PUBLIC_REALTIME_URL,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/web', result.error));
  }

  return result.data;
}

/**
 * Client-safe parser for NEXT_PUBLIC_* variables only.
 */
export function parseWebPublicEnv(rawEnv: Record<string, string | undefined>): WebPublicEnv {
  const result = webPublicEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: rawEnv.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_REALTIME_URL: rawEnv.NEXT_PUBLIC_REALTIME_URL,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/web:public', result.error));
  }

  return result.data;
}

export function getWebEnv(): WebEnv {
  return parseWebEnv(process.env);
}
