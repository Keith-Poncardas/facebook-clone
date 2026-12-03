import { z } from 'zod';
import { LIMITS, THEME_PREFERENCES, USERNAME_REGEX } from '../constants.js';

export const usernameSchema = z
  .string()
  .min(
    LIMITS.USERNAME_MIN_LENGTH,
    `Username must be at least ${LIMITS.USERNAME_MIN_LENGTH} characters`,
  )
  .max(
    LIMITS.USERNAME_MAX_LENGTH,
    `Username must be at most ${LIMITS.USERNAME_MAX_LENGTH} characters`,
  )
  .regex(
    USERNAME_REGEX,
    'Username must contain only lowercase letters, numbers, and underscores',
  );

export const displayNameSchema = z
  .string()
  .trim()
  .min(
    LIMITS.DISPLAY_NAME_MIN_LENGTH,
    `Display name must be at least ${LIMITS.DISPLAY_NAME_MIN_LENGTH} character`,
  )
  .max(
    LIMITS.DISPLAY_NAME_MAX_LENGTH,
    `Display name must be at most ${LIMITS.DISPLAY_NAME_MAX_LENGTH} characters`,
  );

export const bioSchema = z
  .string()
  .trim()
  .max(LIMITS.BIO_MAX_LENGTH, `Bio must be at most ${LIMITS.BIO_MAX_LENGTH} characters`);

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(LIMITS.EMAIL_MAX_LENGTH, `Email must be at most ${LIMITS.EMAIL_MAX_LENGTH} characters`)
  .email('Must be a valid email address');

export const passwordSchema = z
  .string()
  .min(
    LIMITS.PASSWORD_MIN_LENGTH,
    `Password must be at least ${LIMITS.PASSWORD_MIN_LENGTH} characters`,
  )
  .max(
    LIMITS.PASSWORD_MAX_LENGTH,
    `Password must be at most ${LIMITS.PASSWORD_MAX_LENGTH} characters`,
  );

export const themePreferenceSchema = z.enum(THEME_PREFERENCES);

export const signUpSchema = z.object({
  name: displayNameSchema,
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
});

export type SignUpInput = z.infer<typeof signUpSchema>;

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(LIMITS.PASSWORD_MAX_LENGTH),
});

export type SignInInput = z.infer<typeof signInSchema>;

export const updateProfileSchema = z
  .object({
    name: displayNameSchema.optional(),
    username: usernameSchema.optional(),
    bio: bioSchema.nullable().optional(),
    themePreference: themePreferenceSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.username !== undefined ||
      data.bio !== undefined ||
      data.themePreference !== undefined,
    { message: 'At least one profile field must be provided' },
  );

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(LIMITS.PASSWORD_MAX_LENGTH),
  newPassword: passwordSchema,
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
