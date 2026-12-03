import { describe, expect, it } from 'vitest';
import {
  appendTopLevelComments,
  applyCommentDeleteToTree,
  applyRepliesDisabledToSubtree,
  type CommentNodeDto,
  insertCommentIntoTree,
  recomputeSubtreeLockState,
  updateCommentInTree,
  updateCommentLikeInTree,
} from '../comment-types';

const POST_ID = '0195a000-0000-7000-8000-000000000010';
const ALICE_ID = '0195a000-0000-7000-8000-0000000000a1';
const BOB_ID = '0195a000-0000-7000-8000-0000000000b2';

function makeComment(overrides: Partial<CommentNodeDto> = {}): CommentNodeDto {
  return {
    id: overrides.id ?? '0195a000-0000-7000-8000-000000000100',
    postId: POST_ID,
    parentCommentId: null,
    rootCommentId: null,
    depth: 1,
    author: {
      id: ALICE_ID,
      name: 'Alice',
      username: 'alice',
      image: null,
    },
    content: 'Hello',
    isDeleted: false,
    repliesDisabled: false,
    effectiveRepliesDisabled: false,
    isReplyLockedForViewer: false,
    likesCount: 0,
    viewerHasLiked: false,
    canEdit: true,
    canDelete: true,
    canToggleRepliesDisabled: true,
    editedAt: null,
    deletedAt: null,
    createdAt: '2026-12-02T08:00:00.000Z',
    replies: [],
    ...overrides,
  };
}

describe('comment-types tree helpers', () => {
  it('inserts Level-1, Level-2, and Level-3 comments cleanly and deduplicates IDs', () => {
    const l1 = makeComment({ id: 'l1', depth: 1 });
    const l2 = makeComment({
      id: 'l2',
      depth: 2,
      parentCommentId: 'l1',
      rootCommentId: 'l1',
      author: { id: BOB_ID, name: 'Bob', username: 'bob', image: null },
    });
    const l3a = makeComment({
      id: 'l3a',
      depth: 3,
      parentCommentId: 'l2',
      rootCommentId: 'l1',
    });
    const l3b = makeComment({
      id: 'l3b',
      depth: 3,
      parentCommentId: 'l2',
      rootCommentId: 'l1',
      content: 'Reply to L3 attached under L2',
    });

    let tree: CommentNodeDto[] = [];
    tree = insertCommentIntoTree(tree, l1);
    tree = insertCommentIntoTree(tree, l1); // duplicate ignored
    tree = insertCommentIntoTree(tree, l2);
    tree = insertCommentIntoTree(tree, l3a);
    tree = insertCommentIntoTree(tree, l3b);

    expect(tree).toHaveLength(1);
    expect(tree[0]?.replies).toHaveLength(1);
    expect(tree[0]?.replies[0]?.replies.map((r) => r.id)).toEqual(['l3a', 'l3b']);
  });

  it('propagates repliesDisabled across L1->L2->L3 subtree while exempting the locking author', () => {
    const l3 = makeComment({
      id: 'l3',
      depth: 3,
      parentCommentId: 'l2',
      rootCommentId: 'l1',
      author: { id: BOB_ID, name: 'Bob', username: 'bob', image: null },
    });
    const l2 = makeComment({
      id: 'l2',
      depth: 2,
      parentCommentId: 'l1',
      rootCommentId: 'l1',
      author: { id: BOB_ID, name: 'Bob', username: 'bob', image: null },
      replies: [l3],
    });
    const l1 = makeComment({
      id: 'l1',
      depth: 1,
      author: { id: ALICE_ID, name: 'Alice', username: 'alice', image: null },
      replies: [l2],
    });

    // When Alice disables replies on L1 and Bob views the tree, every node is locked for Bob
    const lockedForBob = applyRepliesDisabledToSubtree(
      [l1],
      { ...l1, repliesDisabled: true },
      BOB_ID,
    );
    expect(lockedForBob[0]?.effectiveRepliesDisabled).toBe(true);
    expect(lockedForBob[0]?.isReplyLockedForViewer).toBe(true);
    expect(lockedForBob[0]?.replies[0]?.effectiveRepliesDisabled).toBe(true);
    expect(lockedForBob[0]?.replies[0]?.isReplyLockedForViewer).toBe(true);
    expect(lockedForBob[0]?.replies[0]?.replies[0]?.isReplyLockedForViewer).toBe(true);

    // When Alice (the locking author) views the same tree, she can still reply everywhere in her lock
    const lockedForAlice = recomputeSubtreeLockState(lockedForBob, ALICE_ID);
    expect(lockedForAlice[0]?.effectiveRepliesDisabled).toBe(true);
    expect(lockedForAlice[0]?.isReplyLockedForViewer).toBe(false);
    expect(lockedForAlice[0]?.replies[0]?.isReplyLockedForViewer).toBe(false);
    expect(lockedForAlice[0]?.replies[0]?.replies[0]?.isReplyLockedForViewer).toBe(false);

    // Re-enabling unlocks for Bob across the full subtree
    const unlockedForBob = applyRepliesDisabledToSubtree(
      lockedForBob,
      { ...l1, repliesDisabled: false },
      BOB_ID,
    );
    expect(unlockedForBob[0]?.effectiveRepliesDisabled).toBe(false);
    expect(unlockedForBob[0]?.replies[0]?.replies[0]?.isReplyLockedForViewer).toBe(false);
  });

  it('applies soft-delete while preserving nested replies and hard-delete with pruned tombstones', () => {
    const l2 = makeComment({
      id: 'l2',
      depth: 2,
      parentCommentId: 'l1',
      rootCommentId: 'l1',
    });
    const l1 = makeComment({
      id: 'l1',
      depth: 1,
      replies: [l2],
    });

    const softDeletedPlaceholder = makeComment({
      id: 'l1',
      depth: 1,
      author: null,
      content: null,
      isDeleted: true,
      deletedAt: '2026-12-02T08:10:00.000Z',
      likesCount: 0,
      viewerHasLiked: false,
      canEdit: false,
      canDelete: false,
      canToggleRepliesDisabled: false,
      replies: [],
    });

    const afterSoftDelete = applyCommentDeleteToTree([l1], {
      mode: 'SOFT_DELETED',
      commentId: 'l1',
      comment: softDeletedPlaceholder,
      postCommentsCount: 1,
    });
    expect(afterSoftDelete).toHaveLength(1);
    expect(afterSoftDelete[0]?.isDeleted).toBe(true);
    expect(afterSoftDelete[0]?.content).toBeNull();
    expect(afterSoftDelete[0]?.replies).toHaveLength(1);
    expect(afterSoftDelete[0]?.replies[0]?.id).toBe('l2');

    // Deleting the last child also removes the pruned soft-deleted parent
    const afterHardDeleteWithPrune = applyCommentDeleteToTree(afterSoftDelete, {
      mode: 'HARD_DELETED',
      commentId: 'l2',
      prunedAncestorIds: ['l1'],
      postCommentsCount: 0,
    });
    expect(afterHardDeleteWithPrune).toHaveLength(0);
  });

  it('updates edits, likes, and paginated top-level appends cleanly', () => {
    const l2 = makeComment({ id: 'l2', depth: 2, parentCommentId: 'l1', rootCommentId: 'l1' });
    const l1 = makeComment({ id: 'l1', depth: 1, replies: [l2] });

    const edited = updateCommentInTree([l1], {
      ...l2,
      content: 'Edited reply',
      editedAt: '2026-12-02T08:05:00.000Z',
    });
    expect(edited[0]?.replies[0]?.content).toBe('Edited reply');

    const liked = updateCommentLikeInTree(edited, 'l2', true, 3);
    expect(liked[0]?.replies[0]?.viewerHasLiked).toBe(true);
    expect(liked[0]?.replies[0]?.likesCount).toBe(3);

    const appended = appendTopLevelComments(liked, [l1, makeComment({ id: 'l1b' })]);
    expect(appended.map((c) => c.id)).toEqual(['l1', 'l1b']);
  });
});
