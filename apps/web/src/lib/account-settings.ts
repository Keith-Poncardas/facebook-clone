import {
  accounts,
  and,
  type Database,
  eq,
  mediaAssets,
  ne,
  sessions,
  users,
} from '@repo/db';
import {
  AppError,
  LIMITS,
  type ThemePreference,
  type UpdateProfileInput,
} from '@repo/shared';
import {
  checkRateLimit,
  type CheckRateLimitOptions,
  RATE_LIMIT_POLICIES,
  type RateLimitPolicy,
  type RateLimitRedisEvaluator,
} from '@repo/shared/server';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { type BetterAuthRedisClientLike } from './auth-storage';
import { deleteCloudinaryAsset } from './cloudinary';
import { verifyOwnedAvatarAsset } from './media-assets';
import {
  invalidateProfileCache,
  purgeUserSessionCache,
  syncUserFieldsInSessionCache,
} from './session-cache';

const DAY_MS = 24 * 60 * 60 * 1000;
const USERNAME_COOLDOWN_MS = LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS;

export interface UsernameCooldownInfo {
  canChange: boolean;
  nextEligibleAt: Date | null;
  retryAfterSeconds: number;
}

/**
 * Pure 30-day username change cooldown evaluator.
 */
export function computeUsernameCooldown(
  usernameChangedAt: Date | null | undefined,
  nowMs: number = Date.now(),
): UsernameCooldownInfo {
  if (!usernameChangedAt) {
    return { canChange: true, nextEligibleAt: null, retryAfterSeconds: 0 };
  }

  const nextMs = new Date(usernameChangedAt).getTime() + USERNAME_COOLDOWN_MS;
  if (nowMs >= nextMs) {
    return { canChange: true, nextEligibleAt: null, retryAfterSeconds: 0 };
  }

  return {
    canChange: false,
    nextEligibleAt: new Date(nextMs),
    retryAfterSeconds: Math.max(1, Math.ceil((nextMs - nowMs) / 1000)),
  };
}

export interface AccountSettingsSummary {
  id: string;
  name: string;
  username: string;
  email: string;
  image: string | null;
  bio: string | null;
  themePreference: ThemePreference;
  usernameChangedAt: string | null;
  nextUsernameChangeAt: string | null;
  hasPassword: boolean;
  providers: string[];
  createdAt: string;
}

export async function getAccountSettingsSummary(
  db: Database,
  userId: string,
  nowMs: number = Date.now(),
): Promise<AccountSettingsSummary | null> {
  const [userRow] = await db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      email: users.email,
      image: users.image,
      bio: users.bio,
      themePreference: users.themePreference,
      usernameChangedAt: users.usernameChangedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!userRow) {
    return null;
  }

  const accountRows = await db
    .select({
      providerId: accounts.providerId,
      hasPasswordHash: accounts.password,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));

  const providers = Array.from(new Set(accountRows.map((row) => row.providerId)));
  const hasPassword = accountRows.some(
    (row) => row.providerId === 'credential' && Boolean(row.hasPasswordHash),
  );
  const cooldown = computeUsernameCooldown(userRow.usernameChangedAt, nowMs);

  return {
    id: userRow.id,
    name: userRow.name,
    username: userRow.username,
    email: userRow.email,
    image: userRow.image,
    bio: userRow.bio,
    themePreference: userRow.themePreference,
    usernameChangedAt: userRow.usernameChangedAt ? userRow.usernameChangedAt.toISOString() : null,
    nextUsernameChangeAt: cooldown.nextEligibleAt ? cooldown.nextEligibleAt.toISOString() : null,
    hasPassword,
    providers,
    createdAt: userRow.createdAt.toISOString(),
  };
}

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { code?: unknown; cause?: { code?: unknown } };
  return err.code === '23505' || err.cause?.code === '23505';
}

export interface UpdateProfileDeps {
  db: Database;
  redis: BetterAuthRedisClientLike & RateLimitRedisEvaluator;
  keyPrefix?: string;
  now?: () => number;
  usernameRateLimitPolicy?: RateLimitPolicy;
  rateLimitOptions?: CheckRateLimitOptions;
}

export interface UpdateProfileResult {
  user: {
    id: string;
    name: string;
    username: string;
    bio: string | null;
    image: string | null;
    usernameChangedAt: string | null;
    nextUsernameChangeAt: string | null;
  };
}

export async function updateAccountProfile(
  deps: UpdateProfileDeps,
  userId: string,
  input: Pick<UpdateProfileInput, 'name' | 'username' | 'bio'>,
): Promise<UpdateProfileResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowDate = new Date(nowMs);

  const [current] = await deps.db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      bio: users.bio,
      image: users.image,
      usernameChangedAt: users.usernameChangedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!current) {
    throw AppError.notFound('User account not found.');
  }

  const nextName = input.name !== undefined ? input.name : current.name;
  const nextBio =
    input.bio !== undefined ? (input.bio && input.bio.length > 0 ? input.bio : null) : current.bio;
  const requestedUsername =
    input.username !== undefined ? input.username.trim().toLowerCase() : undefined;
  const isUsernameChanging =
    requestedUsername !== undefined && requestedUsername !== current.username;

  if (isUsernameChanging) {
    const rateLimitResult = await checkRateLimit(
      deps.redis,
      deps.usernameRateLimitPolicy ?? RATE_LIMIT_POLICIES.usernameChange,
      userId,
      {
        keyPrefix: deps.keyPrefix,
        now: deps.now,
        ...deps.rateLimitOptions,
      },
    );
    if (!rateLimitResult.allowed) {
      throw AppError.rateLimited(rateLimitResult.retryAfterSeconds);
    }

    const cooldown = computeUsernameCooldown(current.usernameChangedAt, nowMs);
    if (!cooldown.canChange && cooldown.nextEligibleAt) {
      const nextDateLabel = cooldown.nextEligibleAt.toISOString().slice(0, 10);
      throw new AppError({
        statusCode: 429,
        code: 'RATE_LIMITED',
        message: `You can only change your username once every ${LIMITS.USERNAME_CHANGE_COOLDOWN_DAYS} days. Next change available on ${nextDateLabel}.`,
        retryAfter: cooldown.retryAfterSeconds,
        headers: {
          'Retry-After': String(cooldown.retryAfterSeconds),
        },
      });
    }

    const [taken] = await deps.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.username, requestedUsername), ne(users.id, userId)))
      .limit(1);
    if (taken) {
      throw AppError.conflict('That username is already taken.');
    }
  }

  let updatedRow:
    | {
        id: string;
        name: string;
        username: string;
        bio: string | null;
        image: string | null;
        usernameChangedAt: Date | null;
      }
    | undefined;

  try {
    const [row] = await deps.db
      .update(users)
      .set({
        name: nextName,
        bio: nextBio,
        ...(isUsernameChanging
          ? {
              username: requestedUsername,
              usernameChangedAt: nowDate,
            }
          : {}),
        updatedAt: nowDate,
      })
      .where(eq(users.id, userId))
      .returning({
        id: users.id,
        name: users.name,
        username: users.username,
        bio: users.bio,
        image: users.image,
        usernameChangedAt: users.usernameChangedAt,
      });
    updatedRow = row;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      throw AppError.conflict('That username is already taken.');
    }
    throw error;
  }

  if (!updatedRow) {
    throw AppError.notFound('User account not found.');
  }

  await Promise.all([
    invalidateProfileCache(
      deps.redis,
      isUsernameChanging ? [current.username, updatedRow.username] : [current.username],
      { keyPrefix: deps.keyPrefix },
    ),
    syncUserFieldsInSessionCache(
      deps.db,
      deps.redis,
      userId,
      {
        name: updatedRow.name,
        username: updatedRow.username,
        bio: updatedRow.bio,
      },
      { keyPrefix: deps.keyPrefix },
    ),
  ]);

  const nextCooldown = computeUsernameCooldown(updatedRow.usernameChangedAt, nowMs);

  return {
    user: {
      id: updatedRow.id,
      name: updatedRow.name,
      username: updatedRow.username,
      bio: updatedRow.bio,
      image: updatedRow.image,
      usernameChangedAt: updatedRow.usernameChangedAt
        ? updatedRow.usernameChangedAt.toISOString()
        : null,
      nextUsernameChangeAt: nextCooldown.nextEligibleAt
        ? nextCooldown.nextEligibleAt.toISOString()
        : null,
    },
  };
}

export interface UpdateAvatarDeps {
  db: Database;
  redis: BetterAuthRedisClientLike;
  keyPrefix?: string;
  deleteImage?: (publicId: string) => Promise<{ ok: boolean; reason?: string }>;
}

export interface UpdateAvatarResult {
  image: string | null;
  avatarAssetId: string | null;
  deletedOldPublicId: string | null;
}

export async function updateAccountAvatar(
  deps: UpdateAvatarDeps,
  userId: string,
  assetId: string | null,
): Promise<UpdateAvatarResult> {
  const deleteImage = deps.deleteImage ?? ((publicId) => deleteCloudinaryAsset(publicId));

  const verifiedNewAsset =
    assetId !== null
      ? await verifyOwnedAvatarAsset(deps.db, { assetId, ownerId: userId })
      : null;

  const txResult = await deps.db.transaction(async (tx) => {
    const [currentUser] = await tx
      .select({
        username: users.username,
        avatarAssetId: users.avatarAssetId,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!currentUser) {
      throw AppError.notFound('User account not found.');
    }

    const oldAssetId = currentUser.avatarAssetId;
    let oldPublicId: string | null = null;

    if (oldAssetId && oldAssetId !== assetId) {
      const [oldAsset] = await tx
        .select({ cloudinaryPublicId: mediaAssets.cloudinaryPublicId })
        .from(mediaAssets)
        .where(and(eq(mediaAssets.id, oldAssetId), eq(mediaAssets.ownerId, userId)))
        .limit(1);
      oldPublicId = oldAsset?.cloudinaryPublicId ?? null;
    }

    const nextImage = verifiedNewAsset ? verifiedNewAsset.secureUrl : null;
    const nextAssetId = verifiedNewAsset ? verifiedNewAsset.id : null;

    await tx
      .update(users)
      .set({
        image: nextImage,
        avatarAssetId: nextAssetId,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));

    if (oldAssetId && oldAssetId !== nextAssetId) {
      await tx
        .delete(mediaAssets)
        .where(and(eq(mediaAssets.id, oldAssetId), eq(mediaAssets.ownerId, userId)));
    }

    return {
      username: currentUser.username,
      image: nextImage,
      avatarAssetId: nextAssetId,
      oldPublicId,
    };
  });

  // Post-commit best-effort CDN cleanup and Redis cache synchronization
  await Promise.all([
    txResult.oldPublicId ? deleteImage(txResult.oldPublicId) : Promise.resolve(),
    invalidateProfileCache(deps.redis, [txResult.username], { keyPrefix: deps.keyPrefix }),
    syncUserFieldsInSessionCache(
      deps.db,
      deps.redis,
      userId,
      { image: txResult.image },
      { keyPrefix: deps.keyPrefix },
    ),
  ]);

  return {
    image: txResult.image,
    avatarAssetId: txResult.avatarAssetId,
    deletedOldPublicId: txResult.oldPublicId,
  };
}

export interface ChangePasswordDeps {
  db: Database;
  redis: Pick<BetterAuthRedisClientLike, 'del'>;
  keyPrefix?: string;
}

export async function changeAccountPassword(
  deps: ChangePasswordDeps,
  input: {
    userId: string;
    currentSessionId: string;
    currentPassword: string;
    newPassword: string;
  },
): Promise<{ revokedOtherSessions: number }> {
  const [credentialAccount] = await deps.db
    .select({
      id: accounts.id,
      password: accounts.password,
    })
    .from(accounts)
    .where(and(eq(accounts.userId, input.userId), eq(accounts.providerId, 'credential')))
    .limit(1);

  if (!credentialAccount || !credentialAccount.password) {
    throw AppError.badRequest(
      'Password changes are only available for accounts with an email and password login.',
    );
  }

  const isCurrentValid = await verifyPassword({
    hash: credentialAccount.password,
    password: input.currentPassword,
  });

  if (!isCurrentValid) {
    throw AppError.badRequest('Current password is incorrect.');
  }

  const nextHash = await hashPassword(input.newPassword);

  const revokedTokens = await deps.db.transaction(async (tx) => {
    await tx
      .update(accounts)
      .set({
        password: nextHash,
        updatedAt: new Date(),
      })
      .where(eq(accounts.id, credentialAccount.id));

    const otherSessions = await tx
      .select({ id: sessions.id, token: sessions.token })
      .from(sessions)
      .where(and(eq(sessions.userId, input.userId), ne(sessions.id, input.currentSessionId)));

    if (otherSessions.length > 0) {
      await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, input.userId), ne(sessions.id, input.currentSessionId)));
    }

    return otherSessions.map((row) => row.token);
  });

  if (revokedTokens.length > 0) {
    await purgeUserSessionCache(deps.redis, input.userId, revokedTokens, {
      keyPrefix: deps.keyPrefix,
      includeActiveList: false,
    });
  }

  return { revokedOtherSessions: revokedTokens.length };
}
