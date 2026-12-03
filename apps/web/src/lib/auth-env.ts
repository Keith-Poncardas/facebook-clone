import { formatZodEnvError } from '@repo/shared';
import { z } from 'zod';

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http(s) URL' },
  );

const optionalNonEmptyString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const authEnvSchema = z
  .object({
    BETTER_AUTH_SECRET: z
      .string()
      .trim()
      .min(32, 'Must be at least 32 characters'),
    BETTER_AUTH_URL: httpUrlSchema,
    GOOGLE_CLIENT_ID: optionalNonEmptyString,
    GOOGLE_CLIENT_SECRET: optionalNonEmptyString,
  })
  .superRefine((data, ctx) => {
    const hasId = Boolean(data.GOOGLE_CLIENT_ID);
    const hasSecret = Boolean(data.GOOGLE_CLIENT_SECRET);

    if (hasId && !hasSecret) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_SECRET'],
        message: 'Required when GOOGLE_CLIENT_ID is set',
      });
    }

    if (hasSecret && !hasId) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'Required when GOOGLE_CLIENT_SECRET is set',
      });
    }
  });

export type AuthEnv = z.infer<typeof authEnvSchema>;

/**
 * Pure parser for Better Auth & Google OAuth environment variables.
 * Falls back BETTER_AUTH_URL to NEXT_PUBLIC_APP_URL when omitted and
 * formats errors without ever echoing secret values.
 */
export function parseAuthEnv(rawEnv: Record<string, string | undefined>): AuthEnv {
  const result = authEnvSchema.safeParse({
    BETTER_AUTH_SECRET: rawEnv.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: rawEnv.BETTER_AUTH_URL || rawEnv.NEXT_PUBLIC_APP_URL,
    GOOGLE_CLIENT_ID: rawEnv.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: rawEnv.GOOGLE_CLIENT_SECRET,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/web:auth', result.error));
  }

  return result.data;
}

export function getAuthEnv(): AuthEnv {
  return parseAuthEnv(process.env);
}

/**
 * Non-throwing check used by Server Components to decide whether to render
 * the "Continue with Google" OAuth option.
 */
export function isGoogleOAuthConfigured(
  rawEnv: Record<string, string | undefined> = process.env,
): boolean {
  const clientId = rawEnv.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = rawEnv.GOOGLE_CLIENT_SECRET?.trim();
  return Boolean(clientId && clientSecret);
}
