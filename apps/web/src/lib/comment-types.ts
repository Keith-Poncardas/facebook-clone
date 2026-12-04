/**
 * Browser-safe DTOs and deterministic 3-level tree helpers for nested comments.
 * Zero server-only imports so both Server Components and Client Components can share them.
 */

import type { StoryRingStatus } from '@repo/shared';

export interface CommentAuthorDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface CommentNodeDto {
  id: string;
  postId: string;
  parentCommentId: string | null;
  rootCommentId: string | null;
  depth: 1 | 2 | 3;
  author: CommentAuthorDto | null;
  content: string | null;
  isDeleted: boolean;
  repliesDisabled: boolean;
  effectiveRepliesDisabled: boolean;
  isReplyLockedForViewer: boolean;
  likesCount: number;
  viewerHasLiked: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canToggleRepliesDisabled: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  replies: CommentNodeDto[];
}

export interface PaginatedCommentsResponse {
  items: CommentNodeDto[];
  nextCursor: string | null;
  totalCommentsCount: number;
}

export interface CreateCommentMutationResult {
  comment: CommentNodeDto;
  postCommentsCount: number;
}

export interface EditCommentMutationResult {
  comment: CommentNodeDto;
}

export interface ToggleRepliesDisabledMutationResult {
  comment: CommentNodeDto;
}

export type DeleteCommentMutationResult =
  | {
      mode: 'HARD_DELETED';
      commentId: string;
      prunedAncestorIds: string[];
      postCommentsCount: number;
    }
  | {
      mode: 'SOFT_DELETED';
      commentId: string;
      comment: CommentNodeDto;
      postCommentsCount: number;
    };

export interface CommentLikeMutationResult {
  commentId: string;
  liked: boolean;
  likesCount: number;
}

function normalizeId(value: string | null | undefined): string | null {
  return value ? value.trim().toLowerCase() : null;
}

/**
 * Computes `effectiveRepliesDisabled` and `isReplyLockedForViewer` recursively across
 * a 3-level comment tree using the exact backend invariant:
 * a node is locked for `viewerId` if the node itself OR any ancestor has
 * `repliesDisabled === true && author?.id !== viewerId`.
 */
export function recomputeSubtreeLockState(
  nodes: readonly CommentNodeDto[],
  viewerId: string | null | undefined,
  ancestorRepliesDisabled = false,
  ancestorLockedForViewer = false,
): CommentNodeDto[] {
  const normalizedViewer = normalizeId(viewerId);

  return nodes.map((node) => {
    const nodeAuthorId = normalizeId(node.author?.id);
    const selfLockedForViewer =
      node.repliesDisabled && (!normalizedViewer || nodeAuthorId !== normalizedViewer);
    const effectiveRepliesDisabled = ancestorRepliesDisabled || node.repliesDisabled;
    const isReplyLockedForViewer = ancestorLockedForViewer || selfLockedForViewer;

    return {
      ...node,
      effectiveRepliesDisabled,
      isReplyLockedForViewer,
      replies:
        node.replies.length > 0
          ? recomputeSubtreeLockState(
              node.replies,
              normalizedViewer,
              effectiveRepliesDisabled,
              isReplyLockedForViewer,
            )
          : node.replies,
    };
  });
}

/**
 * Appends a paginated batch of top-level comments while preventing duplicates
 * when new top-level comments were created locally prior to loading more pages.
 */
export function appendTopLevelComments(
  existing: readonly CommentNodeDto[],
  incoming: readonly CommentNodeDto[],
): CommentNodeDto[] {
  if (incoming.length === 0) {
    return [...existing];
  }
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Inserts a newly created Level-1, Level-2, or Level-3 comment into the nested tree.
 * Replies triggered on a Level-3 comment arrive from the server already resolved with
 * `depth: 3` and `parentCommentId` pointing to the shared Level-2 parent.
 */
export function insertCommentIntoTree(
  tree: readonly CommentNodeDto[],
  newComment: CommentNodeDto,
): CommentNodeDto[] {
  if (newComment.depth === 1 || !newComment.parentCommentId) {
    if (tree.some((item) => item.id === newComment.id)) {
      return [...tree];
    }
    return [...tree, newComment];
  }

  if (newComment.depth === 2) {
    return tree.map((l1) => {
      if (l1.id !== newComment.parentCommentId) {
        return l1;
      }
      if (l1.replies.some((item) => item.id === newComment.id)) {
        return l1;
      }
      return {
        ...l1,
        replies: [...l1.replies, newComment],
      };
    });
  }

  // Depth 3 attaches under its Level-2 parent inside its Level-1 root thread
  return tree.map((l1) => {
    if (newComment.rootCommentId && l1.id !== newComment.rootCommentId) {
      return l1;
    }

    let matched = false;
    const nextReplies = l1.replies.map((l2) => {
      if (l2.id !== newComment.parentCommentId) {
        return l2;
      }
      matched = true;
      if (l2.replies.some((item) => item.id === newComment.id)) {
        return l2;
      }
      return {
        ...l2,
        replies: [...l2.replies, newComment],
      };
    });

    return matched ? { ...l1, replies: nextReplies } : l1;
  });
}

/**
 * Replaces scalar metadata on a matching comment node while preserving its nested `replies`.
 */
export function updateCommentInTree(
  tree: readonly CommentNodeDto[],
  updated: CommentNodeDto,
): CommentNodeDto[] {
  return tree.map((node) => {
    if (node.id === updated.id) {
      return {
        ...updated,
        replies: node.replies,
      };
    }
    if (node.replies.length === 0) {
      return node;
    }
    const nextReplies = updateCommentInTree(node.replies, updated);
    return nextReplies === node.replies ? node : { ...node, replies: nextReplies };
  });
}

/**
 * Updates `repliesDisabled` on the target comment and propagates the effective
 * subtree lock flags down through all Level-2 and Level-3 descendants.
 */
export function applyRepliesDisabledToSubtree(
  tree: readonly CommentNodeDto[],
  updated: CommentNodeDto,
  viewerId: string | null | undefined,
): CommentNodeDto[] {
  const withUpdatedNode = updateCommentInTree(tree, updated);
  return recomputeSubtreeLockState(withUpdatedNode, viewerId);
}

/**
 * Applies a hybrid delete response (`HARD_DELETED` with optional pruned soft-deleted
 * ancestors, or `SOFT_DELETED` placeholder preserving existing child replies).
 */
export function applyCommentDeleteToTree(
  tree: readonly CommentNodeDto[],
  result: DeleteCommentMutationResult,
): CommentNodeDto[] {
  if (result.mode === 'SOFT_DELETED') {
    return updateCommentInTree(tree, result.comment);
  }

  const removeIds = new Set<string>([result.commentId, ...result.prunedAncestorIds]);

  const pruneNodes = (nodes: readonly CommentNodeDto[]): CommentNodeDto[] => {
    const kept: CommentNodeDto[] = [];
    for (const node of nodes) {
      if (removeIds.has(node.id)) {
        continue;
      }
      kept.push({
        ...node,
        replies: node.replies.length > 0 ? pruneNodes(node.replies) : node.replies,
      });
    }
    return kept;
  };

  return pruneNodes(tree);
}

/**
 * Updates optimistic or server-confirmed like state on a single comment at any depth.
 */
export function updateCommentLikeInTree(
  tree: readonly CommentNodeDto[],
  commentId: string,
  liked: boolean,
  likesCount: number,
): CommentNodeDto[] {
  return tree.map((node) => {
    if (node.id === commentId) {
      return {
        ...node,
        viewerHasLiked: liked,
        likesCount,
      };
    }
    if (node.replies.length === 0) {
      return node;
    }
    return {
      ...node,
      replies: updateCommentLikeInTree(node.replies, commentId, liked, likesCount),
    };
  });
}
