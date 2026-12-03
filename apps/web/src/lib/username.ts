import { randomBytes } from 'node:crypto';
import { LIMITS, USERNAME_REGEX } from '@repo/shared';

export interface UsernameSeed {
  name?: string | null;
  email?: string | null;
}

export interface GenerateUniqueUsernameOptions {
  maxAttempts?: number;
  randomSuffix?: () => string;
}

function defaultRandomSuffix(): string {
  return randomBytes(3).toString('hex'); // 6 lowercase hex chars
}

/**
 * Derives a valid lowercase URL-safe base username matching `^[a-z0-9_]{3,30}$`
 * from an OAuth display name or email local-part.
 */
export function normalizeUsernameBase(seed: UsernameSeed): string {
  const rawName = seed.name?.trim() ?? '';
  const rawEmailLocal = seed.email?.split('@')[0]?.trim() ?? '';
  const primarySource = rawName.length > 0 ? rawName : rawEmailLocal;

  let cleaned = primarySource
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (cleaned.length === 0) {
    cleaned = 'user';
  }

  if (cleaned.length < LIMITS.USERNAME_MIN_LENGTH) {
    cleaned = `user_${cleaned}`;
  }

  if (cleaned.length > LIMITS.USERNAME_MAX_LENGTH) {
    cleaned = cleaned.slice(0, LIMITS.USERNAME_MAX_LENGTH).replace(/_+$/g, '');
    if (cleaned.length < LIMITS.USERNAME_MIN_LENGTH) {
      cleaned = 'user';
    }
  }

  return cleaned;
}

/**
 * Generates a unique, URL-safe username matching `^[a-z0-9_]{3,30}$`, appending
 * bounded random suffixes whenever a candidate is already taken.
 */
export async function generateUniqueUsername(
  seed: UsernameSeed,
  isTaken: (candidate: string) => Promise<boolean>,
  options: GenerateUniqueUsernameOptions = {},
): Promise<string> {
  const maxAttempts = options.maxAttempts ?? 10;
  const makeSuffix = options.randomSuffix ?? defaultRandomSuffix;
  const base = normalizeUsernameBase(seed);

  if (USERNAME_REGEX.test(base) && !(await isTaken(base))) {
    return base;
  }

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const suffix = makeSuffix().toLowerCase().replace(/[^a-z0-9]/g, '') || defaultRandomSuffix();
    const maxBaseLength = Math.max(1, LIMITS.USERNAME_MAX_LENGTH - suffix.length - 1);
    const trimmedBase = base.slice(0, maxBaseLength).replace(/_+$/g, '') || 'user';
    const candidate = `${trimmedBase}_${suffix}`.slice(0, LIMITS.USERNAME_MAX_LENGTH);

    if (USERNAME_REGEX.test(candidate) && !(await isTaken(candidate))) {
      return candidate;
    }
  }

  const fallback = `user_${randomBytes(4).toString('hex')}`;
  return fallback;
}
