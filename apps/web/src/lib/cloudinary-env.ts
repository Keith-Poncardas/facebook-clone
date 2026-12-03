import { formatZodEnvError } from '@repo/shared';
import { z } from 'zod';

/**
 * Prevents accidental execution of Cloudinary server-only modules in browser bundles.
 */
export function assertCloudinaryServerRuntime(): void {
  if (typeof window !== 'undefined' && !process.env.VITEST) {
    throw new Error(
      '[@repo/web:cloudinary] Cloudinary server utilities must never be imported or executed in client code.',
    );
  }
}

export const cloudinaryEnvSchema = z.object({
  CLOUDINARY_CLOUD_NAME: z
    .string()
    .trim()
    .min(1, 'CLOUDINARY_CLOUD_NAME is required')
    .regex(/^[a-zA-Z0-9_-]+$/, 'CLOUDINARY_CLOUD_NAME contains invalid characters'),
  CLOUDINARY_API_KEY: z.string().trim().min(1, 'CLOUDINARY_API_KEY is required'),
  CLOUDINARY_API_SECRET: z.string().trim().min(1, 'CLOUDINARY_API_SECRET is required'),
});

export type CloudinaryEnv = z.infer<typeof cloudinaryEnvSchema>;

export function parseCloudinaryEnv(
  rawEnv: Record<string, string | undefined> = process.env,
): CloudinaryEnv {
  assertCloudinaryServerRuntime();

  const result = cloudinaryEnvSchema.safeParse({
    CLOUDINARY_CLOUD_NAME: rawEnv.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: rawEnv.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: rawEnv.CLOUDINARY_API_SECRET,
  });

  if (!result.success) {
    throw new Error(formatZodEnvError('@repo/web:cloudinary', result.error));
  }

  return result.data;
}

export function isCloudinaryConfigured(
  rawEnv: Record<string, string | undefined> = process.env,
): boolean {
  const result = cloudinaryEnvSchema.safeParse({
    CLOUDINARY_CLOUD_NAME: rawEnv.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: rawEnv.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: rawEnv.CLOUDINARY_API_SECRET,
  });
  return result.success;
}

export function getCloudinaryEnv(): CloudinaryEnv {
  return parseCloudinaryEnv(process.env);
}
