import {
  accounts,
  and,
  asc,
  comments,
  conversationParticipants,
  conversations,
  count,
  type Database,
  eq,
  sessions,
  sql,
  users,
} from '@repo/db';
import { AppError, LIMITS, REDIS_CHANNELS, REDIS_KEYS } from '@repo/shared';
import {
  createLogger,
  type Logger,
  publishRealtimeEvent,
  type RedisPublisherLike,
} from '@repo/shared/server';
import { verifyPassword } from 'better-auth/crypto';
import { z } from 'zod';
import { type BetterAuthRedisClientLike } from './auth-storage';
import {
  type CloudinaryBatchDeleteResult,
  deleteCloudinaryAssetsBestEffort,
} from './cloudinary';
import { collectUserMediaPublicIds } from './media-assets';
import { invalidateProfileCache, purgeUserSessionCache } from './session-cache';

/** Fresh OAuth session re-authentication window for password-less (Google-only) accounts. */
export const OAUTH_DELETE_REAUTH_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

export function isFreshOAuthReauthSession(
  sessionCreatedAt: Date,
  nowMs: number = Date.now(),
): boolean {
  const sessionAgeMs = nowMs - new Date(sessionCreatedAt).getTime();
  return Number.isFinite(sessionAgeMs) && sessionAgeMs <= OAUTH_DELETE_REAUTH_WINDOW_MS;
}

export const deleteAccountSchema = z.object({
  confirmText: z.literal('DELETE', {
    message: 'Type DELETE to confirm permanent account deletion.',
  }),
  currentPassword: z.string().max(LIMITS.PASSWORD_MAX_LENGTH).optional(),
});

export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;

export interface DeleteAccountDeps {
  db: Database;
  redis: Pick<BetterAuthRedisClientLike, 'del'> & RedisPublisherLike;
  keyPrefix?: string;
  now?: () => number;
  logger?: Logger;
  deleteAssets?: (publicIds: readonly string[]) => Promise<CloudinaryBatchDeleteResult>;
}

export interface DeleteAccountResult {
  deleted: true;
  collectedPublicIds: string[];
  affectedGroupConversationIds: string[];
  revokedSessionCount: number;
}

/**
 * Executes the immediate Hybrid Delete + Anonymize account deletion workflow
 * defined in docs/database/architecture.md Section 4.2:
 *
 * Pre-transaction:
 * - Verifies explicit re-authentication (credential password OR fresh <=10m OAuth session).
 *
 * Single PostgreSQL transaction:
 * 1. Collects all owned Cloudinary public IDs, active session tokens, and current username.
 * 2. Locks each GROUP conversation (FOR UPDATE), removes participant, deletes empty groups,
 *    or promotes oldest remaining member (joined_at ASC) to ADMIN when no admin remains.
 * 3. Bottom-up (depth 3 -> 2 -> 1) hard-deletes authored leaf comments with zero child replies;
 *    anonymizes remaining parent comments with active replies (author_id=NULL, content=NULL, deleted_at=now).
 * 4. Deletes users row (cascades sessions, accounts, posts, stories, story_reactions, story_views,
 *    likes, social links, notifications, media_assets [including STORY_IMAGE]; ON DELETE SET NULL
 *    anonymizes messages.sender_id, detaches messages.story_id, & detaches posts.shared_post_id).
 * 5. Cleans up any DIRECT conversations left with 0 participants.
 *
 * Post-commit (best-effort):
 * - Purges Better Auth Redis sessions, profile cache, and unread notifications cache.
 * - Publishes rt:control:evict (per group) and rt:control:disconnect (account_deleted).
 * - Best-effort deletes all collected Cloudinary assets.
 */
export async function deleteUserAccountHybrid(
  deps: DeleteAccountDeps,
  input: {
    userId: string;
    sessionCreatedAt: Date;
    confirmText: 'DELETE';
    currentPassword?: string;
  },
): Promise<DeleteAccountResult> {
  const logger = deps.logger ?? createLogger('account-deletion');
  const nowMs = (deps.now ?? Date.now)();
  const nowDate = new Date(nowMs);
  const deleteAssets = deps.deleteAssets ?? ((ids) => deleteCloudinaryAssetsBestEffort(ids));

  // 0. Mandatory re-authentication verification before opening destructive transaction
  const accountRows = await deps.db
    .select({
      providerId: accounts.providerId,
      password: accounts.password,
    })
    .from(accounts)
    .where(eq(accounts.userId, input.userId));

  const credentialAccount = accountRows.find(
    (row) => row.providerId === 'credential' && Boolean(row.password),
  );

  if (credentialAccount && credentialAccount.password) {
    if (!input.currentPassword || input.currentPassword.length === 0) {
      throw AppError.forbidden(
        'Please enter your current password to verify account deletion.',
      );
    }

    const validPassword = await verifyPassword({
      hash: credentialAccount.password,
      password: input.currentPassword,
    });
    if (!validPassword) {
      throw AppError.forbidden('Password verification failed.');
    }
  } else {
    const sessionAgeMs = nowMs - new Date(input.sessionCreatedAt).getTime();
    if (!Number.isFinite(sessionAgeMs) || sessionAgeMs > OAUTH_DELETE_REAUTH_WINDOW_MS) {
      throw AppError.forbidden(
        'Please re-authenticate with Google before deleting your account.',
      );
    }
  }

  // 1-5. Atomic PostgreSQL Hybrid Delete + Anonymize transaction
  const txSummary = await deps.db.transaction(async (tx) => {
    const [targetUser] = await tx
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);

    if (!targetUser) {
      throw AppError.notFound('User account not found.');
    }

    // 1. Collect Cloudinary public IDs and active session tokens before cascade delete
    const collectedPublicIds = await collectUserMediaPublicIds(tx, input.userId);
    const activeSessionRows = await tx
      .select({ token: sessions.token })
      .from(sessions)
      .where(eq(sessions.userId, input.userId));
    const sessionTokens = activeSessionRows.map((row) => row.token);

    // 2. Group chat admin handoff & empty group cleanup (plus track DIRECT conversations)
    const memberships = await tx
      .select({
        conversationId: conversationParticipants.conversationId,
        type: conversations.type,
      })
      .from(conversationParticipants)
      .innerJoin(conversations, eq(conversations.id, conversationParticipants.conversationId))
      .where(eq(conversationParticipants.userId, input.userId));

    const groupConversationIds = memberships
      .filter((m) => m.type === 'GROUP')
      .map((m) => m.conversationId);
    const directConversationIds = memberships
      .filter((m) => m.type === 'DIRECT')
      .map((m) => m.conversationId);

    const affectedGroupConversationIds: string[] = [];

    for (const groupId of groupConversationIds) {
      await tx.execute(sql`SELECT id FROM conversations WHERE id = ${groupId} FOR UPDATE`);

      await tx
        .delete(conversationParticipants)
        .where(
          and(
            eq(conversationParticipants.conversationId, groupId),
            eq(conversationParticipants.userId, input.userId),
          ),
        );

      const remaining = await tx
        .select({
          userId: conversationParticipants.userId,
          role: conversationParticipants.role,
        })
        .from(conversationParticipants)
        .where(eq(conversationParticipants.conversationId, groupId))
        .orderBy(asc(conversationParticipants.joinedAt));

      if (remaining.length === 0) {
        await tx.delete(conversations).where(eq(conversations.id, groupId));
      } else {
        const hasAdmin = remaining.some((participant) => participant.role === 'ADMIN');
        if (!hasAdmin && remaining[0]) {
          await tx
            .update(conversationParticipants)
            .set({ role: 'ADMIN' })
            .where(
              and(
                eq(conversationParticipants.conversationId, groupId),
                eq(conversationParticipants.userId, remaining[0].userId),
              ),
            );
        }
      }

      affectedGroupConversationIds.push(groupId);
    }

    // 3. Hybrid comment cleanup: bottom-up leaf deletion (depth 3 -> 2 -> 1), then parent anonymization
    for (const depth of [3, 2, 1] as const) {
      await tx.execute(sql`
        DELETE FROM comments AS c
        WHERE c.author_id = ${input.userId}
          AND c.depth = ${depth}
          AND NOT EXISTS (
            SELECT 1 FROM comments AS child WHERE child.parent_comment_id = c.id
          )
      `);
    }

    await tx
      .update(comments)
      .set({
        authorId: null,
        content: null,
        deletedAt: nowDate,
        updatedAt: nowDate,
      })
      .where(eq(comments.authorId, input.userId));

    // 4. Delete user row (cascades personal data/posts/sessions/media_assets; anonymizes messages.sender_id)
    await tx.delete(users).where(eq(users.id, input.userId));

    // 5. Clean up any DIRECT conversations left with 0 remaining participants
    for (const directId of directConversationIds) {
      const [remainingDirect] = await tx
        .select({ value: count() })
        .from(conversationParticipants)
        .where(eq(conversationParticipants.conversationId, directId));

      if (Number(remainingDirect?.value ?? 0) === 0) {
        await tx.delete(conversations).where(eq(conversations.id, directId));
      }
    }

    return {
      username: targetUser.username,
      collectedPublicIds,
      sessionTokens,
      affectedGroupConversationIds,
    };
  });

  // Post-commit best-effort side effects (never fail the completed account deletion)
  const prefix = deps.keyPrefix ?? '';

  await Promise.allSettled([
    purgeUserSessionCache(deps.redis, input.userId, txSummary.sessionTokens, {
      keyPrefix: prefix,
      logger,
    }),
    invalidateProfileCache(deps.redis, [txSummary.username], {
      keyPrefix: prefix,
      logger,
    }),
    deps.redis
      .del(`${prefix}${REDIS_KEYS.unreadNotifications(input.userId)}`)
      .catch((error) => logger.warn('Failed to purge unread notification cache on account delete', { error })),
    ...txSummary.affectedGroupConversationIds.map((conversationId) =>
      publishRealtimeEvent(
        deps.redis,
        REDIS_CHANNELS.CONTROL_EVICT,
        {
          userId: input.userId,
          conversationId,
          reason: 'deleted',
        },
      ).catch((error) => logger.warn('Failed to publish rt:control:evict on account delete', { error })),
    ),
    publishRealtimeEvent(
      deps.redis,
      REDIS_CHANNELS.CONTROL_DISCONNECT,
      {
        userId: input.userId,
        reason: 'account_deleted',
      },
    ).catch((error) => logger.warn('Failed to publish rt:control:disconnect on account delete', { error })),
    deleteAssets(txSummary.collectedPublicIds).catch((error) =>
      logger.warn('Best-effort Cloudinary cleanup failed during account delete', { error }),
    ),
  ]);

  return {
    deleted: true,
    collectedPublicIds: txSummary.collectedPublicIds,
    affectedGroupConversationIds: txSummary.affectedGroupConversationIds,
    revokedSessionCount: txSummary.sessionTokens.length,
  };
}
