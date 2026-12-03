import { formatZodEnvError } from '@repo/shared';
import { z } from 'zod';

const postgresUrlSchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid postgres:// or postgresql:// connection URL' },
  );

export const dbEnvSchema = z
  .object({
    DATABASE_URL: postgresUrlSchema,
    DATABASE_DIRECT_URL: postgresUrlSchema.optional(),
  })
  .transform((env) => ({
    DATABASE_URL: env.DATABASE_URL,
    DATABASE_DIRECT_URL: env.DATABASE_DIRECT_URL ?? env.DATABASE_URL,
  }));

export type DbEnv = z.infer<typeof dbEnvSchema>;

/**
 * Pure Zod parser for @repo/db connection environment variables.
 * Never echoes raw credentials or URLs on validation failure.
 */
export function parseDbEnv(rawEnv: Record<string, string | undefined>): DbEnv {
  const result = dbEnvSchema.safeParse({
    DATABASE_URL: rawEnv.DATABASE_URL,
    DATABASE_DIRECT_URL: rawEnv.DATABASE_DIRECT_URL || undefined,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/db', result.error));
  }

  return result.data;
}

export function getDbEnv(): DbEnv {
  return parseDbEnv(process.env);
}
