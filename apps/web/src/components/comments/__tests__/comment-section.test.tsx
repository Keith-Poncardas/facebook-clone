import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CommentNodeDto } from '@/lib/comment-types';
import { CommentSection } from '../comment-section';

const POST_ID = '0195a000-0000-7000-8000-000000000010';
const ALICE = { id: '0195a000-0000-7000-8000-0000000000a1', name: 'Alice', username: 'alice', image: null };
const BOB = { id: '0195a000-0000-7000-8000-0000000000b2', name: 'Bob', username: 'bob', image: null };

function makeNode(overrides: Partial<CommentNodeDto> = {}): CommentNodeDto {
  return {
    id: overrides.id ?? 'c-1',
    postId: POST_ID,
    parentCommentId: null,
    rootCommentId: null,
    depth: 1,
    author: ALICE,
    content: 'Top-level comment',
    isDeleted: false,
    repliesDisabled: false,
    effectiveRepliesDisabled: false,
    isReplyLockedForViewer: false,
    likesCount: 0,
    viewerHasLiked: false,
    canEdit: false,
    canDelete: false,
    canToggleRepliesDisabled: false,
    editedAt: null,
    deletedAt: null,
    createdAt: '2026-12-02T08:00:00.000Z',
    replies: [],
    ...overrides,
  };
}

describe('CommentSection UI', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders 3-level nested comments, soft-deleted placeholder preserving child replies, and unauthenticated sign-in prompt', () => {
    const l3 = makeNode({
      id: 'c-l3',
      depth: 3,
      parentCommentId: 'c-l2',
      rootCommentId: 'c-l1',
      author: ALICE,
      content: 'Level 3 reply',
    });
    const l2 = makeNode({
      id: 'c-l2',
      depth: 2,
      parentCommentId: 'c-l1',
      rootCommentId: 'c-l1',
      author: BOB,
      content: 'Level 2 reply',
      replies: [l3],
    });
    const deletedL1 = makeNode({
      id: 'c-l1',
      depth: 1,
      author: null,
      content: null,
      isDeleted: true,
      deletedAt: '2026-12-02T08:05:00.000Z',
      replies: [l2],
    });

    render(
      <CommentSection
        postId={POST_ID}
        initialComments={{ items: [deletedL1], nextCursor: null, totalCommentsCount: 2 }}
        viewer={null}
      />,
    );

    expect(screen.getByText('[Comment deleted]')).toBeInTheDocument();
    expect(screen.getByText('Level 2 reply')).toBeInTheDocument();
    expect(screen.getByText('Level 3 reply')).toBeInTheDocument();
    expect(screen.getByText(/sign in to comment/i)).toBeInTheDocument();
    expect(screen.queryByTestId('comment-composer-form')).not.toBeInTheDocument();
  });

  it('hides Reply controls across locked parent and descendant replies for other users while showing lock badges', () => {
    const lockedL2 = makeNode({
      id: 'c-l2',
      depth: 2,
      parentCommentId: 'c-l1',
      rootCommentId: 'c-l1',
      author: BOB,
      content: 'Existing reply',
      repliesDisabled: false,
      effectiveRepliesDisabled: true,
      isReplyLockedForViewer: true,
    });
    const lockedL1 = makeNode({
      id: 'c-l1',
      depth: 1,
      author: ALICE,
      content: 'Locked thread root',
      repliesDisabled: true,
      effectiveRepliesDisabled: true,
      isReplyLockedForViewer: true,
      replies: [lockedL2],
    });

    render(
      <CommentSection
        postId={POST_ID}
        initialComments={{ items: [lockedL1], nextCursor: null, totalCommentsCount: 2 }}
        viewer={BOB}
      />,
    );

    expect(screen.getByTestId('comment-replies-disabled-badge-c-l1')).toHaveTextContent(
      'Replies disabled',
    );
    expect(screen.getByTestId('comment-thread-locked-badge-c-l2')).toHaveTextContent(
      'Replies disabled on thread',
    );
    expect(screen.queryByTestId('comment-reply-trigger-c-l1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('comment-reply-trigger-c-l2')).not.toBeInTheDocument();
  });

  it('submits a new top-level comment, toggles comment like optimistically, and syncs live count', async () => {
    const onCountChange = vi.fn();
    const createdNode = makeNode({
      id: 'c-new',
      content: 'Brand new comment',
      canEdit: true,
      canDelete: true,
      canToggleRepliesDisabled: true,
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ comment: createdNode, postCommentsCount: 1 }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ commentId: 'c-new', liked: true, likesCount: 1 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    render(
      <CommentSection
        postId={POST_ID}
        initialComments={{ items: [], nextCursor: null, totalCommentsCount: 0 }}
        viewer={ALICE}
        onCommentsCountChange={onCountChange}
      />,
    );

    expect(screen.getByTestId('comments-empty-state')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('comment-composer-input'), {
      target: { value: 'Brand new comment' },
    });
    fireEvent.click(screen.getByTestId('comment-composer-submit'));

    await waitFor(() => {
      expect(screen.getByText('Brand new comment')).toBeInTheDocument();
    });
    expect(onCountChange).toHaveBeenCalledWith(1);
    expect(screen.getByTestId('comments-section-count')).toHaveTextContent('1');

    fireEvent.click(screen.getByTestId('comment-like-c-new'));
    await waitFor(() => {
      expect(screen.getByTestId('comment-like-c-new')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('comment-likes-count-c-new')).toHaveTextContent('1 like');
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('loads additional paginated top-level comments via Load more button', async () => {
    const first = makeNode({ id: 'c-1', content: 'First comment' });
    const second = makeNode({ id: 'c-2', content: 'Second comment' });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ items: [second], nextCursor: null, totalCommentsCount: 2 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(
      <CommentSection
        postId={POST_ID}
        initialComments={{ items: [first], nextCursor: 'cursor-1', totalCommentsCount: 2 }}
        viewer={ALICE}
      />,
    );

    fireEvent.click(screen.getByTestId('load-more-comments'));

    await waitFor(() => {
      expect(screen.getByText('Second comment')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('load-more-comments')).not.toBeInTheDocument();
  });
});
