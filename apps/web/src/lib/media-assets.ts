import { and, type Database, eq, inArray, mediaAssets } from '@repo/db';
import { AppError, LIMITS, uuidSchema } from '@repo/shared';

export type MediaAssetRow = typeof mediaAssets.$inferSelect;
export type MediaDbExecutor = Pick<Database, 'select' | 'update' | 'delete'>;

export interface VerifyOwnedAvatarAssetInput {
  assetId: string;
  ownerId: string;
}

export interface VerifyOwnedStoryAssetInput {
  assetId: string;
  ownerId: string;
}

export interface VerifyOwnedPostAssetsInput {
  assetIds: readonly string[];
  ownerId: string;
  existingPostId?: string;
}

export interface SyncPostMediaAttachmentsInput {
  postId: string;
  ownerId: string;
  assetIds: readonly string[];
}

export interface SyncPostMediaAttachmentsResult {
  attachedAssets: MediaAssetRow[];
  removedPublicIds: string[];
}

/**
 * Verifies that an uploaded avatar asset exists, belongs to `ownerId`, and has `purpose = 'AVATAR'`.
 * Prevents cross-user Cloudinary asset hijacking during profile avatar updates (P2-S4).
 */
export async function verifyOwnedAvatarAsset(
  db: Pick<Database, 'select'>,
  input: VerifyOwnedAvatarAssetInput,
): Promise<MediaAssetRow> {
  if (!uuidSchema.safeParse(input.assetId).success) {
    throw AppError.badRequest('Invalid media asset ID.');
  }

  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.id, input.assetId))
    .limit(1);

  if (!asset) {
    throw AppError.notFound('Media asset not found.');
  }

  if (asset.ownerId !== input.ownerId) {
    throw AppError.forbidden('You do not have permission to use this media asset.');
  }

  if (asset.purpose !== 'AVATAR') {
    throw AppError.badRequest('Selected media asset is not a profile avatar.');
  }

  return asset;
}

/**
 * Verifies that an uploaded story image exists, belongs to `ownerId`, has `purpose = 'STORY_IMAGE'`,
 * and is not already attached to any story or post.
 */
export async function verifyOwnedStoryAsset(
  db: Pick<Database, 'select'>,
  input: VerifyOwnedStoryAssetInput,
): Promise<MediaAssetRow> {
  if (!uuidSchema.safeParse(input.assetId).success) {
    throw AppError.badRequest('Invalid media asset ID.');
  }

  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.id, input.assetId))
    .limit(1);

  if (!asset) {
    throw AppError.notFound('Media asset not found.');
  }

  if (asset.ownerId !== input.ownerId) {
    throw AppError.forbidden('You do not have permission to use this media asset.');
  }

  if (asset.purpose !== 'STORY_IMAGE') {
    throw AppError.badRequest('Only STORY_IMAGE assets can be attached to image stories.');
  }

  if (asset.attachedStoryId !== null || asset.attachedPostId !== null) {
    throw AppError.conflict('This media asset is already attached.');
  }

  return asset;
}

/**
 * Verifies up to 4 unique post image assets exist, belong to `ownerId`, have `purpose = 'POST_IMAGE'`,
 * and are either unattached or already attached to `existingPostId`.
 * Returns verified rows in the caller's exact display order.
 */
export async function verifyOwnedPostAssets(
  db: Pick<Database, 'select'>,
  input: VerifyOwnedPostAssetsInput,
): Promise<MediaAssetRow[]> {
  if (input.assetIds.length === 0) {
    return [];
  }

  if (input.assetIds.length > LIMITS.POST_MAX_IMAGES) {
    throw AppError.badRequest(
      `A post can have at most ${LIMITS.POST_MAX_IMAGES} attached images.`,
    );
  }

  const seen = new Set<string>();
  for (const id of input.assetIds) {
    if (!uuidSchema.safeParse(id).success) {
      throw AppError.badRequest('One or more media asset IDs are invalid.');
    }
    if (seen.has(id)) {
      throw AppError.badRequest('Duplicate media asset IDs are not allowed.');
    }
    seen.add(id);
  }

  const rows = await db
    .select()
    .from(mediaAssets)
    .where(inArray(mediaAssets.id, [...input.assetIds]));

  const rowById = new Map<string, MediaAssetRow>(rows.map((row) => [row.id, row]));

  if (rowById.size !== input.assetIds.length) {
    throw AppError.notFound('One or more referenced media assets were not found.');
  }

  const ordered: MediaAssetRow[] = [];
  for (const id of input.assetIds) {
    const asset = rowById.get(id)!;

    if (asset.ownerId !== input.ownerId) {
      throw AppError.forbidden('You do not have permission to attach this media asset.');
    }

    if (asset.purpose !== 'POST_IMAGE') {
      throw AppError.badRequest('Only POST_IMAGE assets can be attached to posts.');
    }

    if (asset.attachedStoryId !== null) {
      throw AppError.conflict('One or more media assets are already attached to a story.');
    }

    if (asset.attachedPostId !== null && asset.attachedPostId !== input.existingPostId) {
      throw AppError.conflict('One or more media assets are already attached to another post.');
    }

    ordered.push(asset);
  }

  return ordered;
}

/**
 * Atomically reconciles a post's attached images inside a DB transaction (P3-S2):
 * 1. Verifies caller ownership and post-image eligibility.
 * 2. Deletes any previously attached images removed during an edit, returning their
 *    `cloudinaryPublicId`s for post-commit best-effort CDN cleanup.
 * 3. Safely resets `attached_post_id` & `display_order` before assigning final `0..n-1`
 *    positions so reordering existing images never collides with `media_assets_post_order_uidx`.
 */
export async function syncPostMediaAttachments(
  tx: MediaDbExecutor,
  input: SyncPostMediaAttachmentsInput,
): Promise<SyncPostMediaAttachmentsResult> {
  const verifiedAssets = await verifyOwnedPostAssets(tx, {
    assetIds: input.assetIds,
    ownerId: input.ownerId,
    existingPostId: input.postId,
  });

  const currentlyAttached = await tx
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.attachedPostId, input.postId), eq(mediaAssets.ownerId, input.ownerId)));

  const keepIdSet = new Set(input.assetIds);
  const removedRows = currentlyAttached.filter((row) => !keepIdSet.has(row.id));
  const removedPublicIds = removedRows.map((row) => row.cloudinaryPublicId);

  if (removedRows.length > 0) {
    await tx
      .delete(mediaAssets)
      .where(
        inArray(
          mediaAssets.id,
          removedRows.map((row) => row.id),
        ),
      );
  }

  if (currentlyAttached.length > removedRows.length) {
    // Detach remaining kept rows momentarily so display_order updates cannot collide on partial unique index
    await tx
      .update(mediaAssets)
      .set({ attachedPostId: null, displayOrder: null })
      .where(and(eq(mediaAssets.attachedPostId, input.postId), eq(mediaAssets.ownerId, input.ownerId)));
  }

  const attachedAssets: MediaAssetRow[] = [];
  for (let order = 0; order < verifiedAssets.length; order += 1) {
    const target = verifiedAssets[order]!;
    const [updated] = await tx
      .update(mediaAssets)
      .set({
        attachedPostId: input.postId,
        displayOrder: order,
      })
      .where(and(eq(mediaAssets.id, target.id), eq(mediaAssets.ownerId, input.ownerId)))
      .returning();

    if (updated) {
      attachedAssets.push(updated);
    }
  }

  return {
    attachedAssets,
    removedPublicIds,
  };
}

/**
 * Returns every `cloudinaryPublicId` owned by a user (avatars + post images)
 * for post-commit best-effort CDN cleanup during Hybrid Account Deletion (P2-S4).
 */
export async function collectUserMediaPublicIds(
  db: Pick<Database, 'select'>,
  ownerId: string,
): Promise<string[]> {
  const rows = await db
    .select({ cloudinaryPublicId: mediaAssets.cloudinaryPublicId })
    .from(mediaAssets)
    .where(eq(mediaAssets.ownerId, ownerId));

  return rows.map((row) => row.cloudinaryPublicId);
}
