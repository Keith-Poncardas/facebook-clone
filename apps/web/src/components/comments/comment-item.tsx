'use client';

import { type FormEvent, type KeyboardEvent, useRef, useState } from 'react';
import Link from 'next/link';
import { LIMITS } from '@repo/shared';
import {
  Loader2,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  SendHorizontal,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  type CommentLikeMutationResult,
  type CommentNodeDto,
  type CreateCommentMutationResult,
  type DeleteCommentMutationResult,
  type EditCommentMutationResult,
  type ToggleRepliesDisabledMutationResult,
} from '@/lib/comment-types';
import { getUserInitials } from '@/lib/initials';
import { formatPostTimestamp } from '@/lib/post-types';
import { cn } from '@/lib/utils';
import type { CommentViewerSummary } from './comment-section';
import { DeleteCommentDialog } from './delete-comment-dialog';

export interface CommentItemProps {
  comment: CommentNodeDto;
  postId: string;
  isAuthenticated: boolean;
  viewer?: CommentViewerSummary | null;
  highlightedCommentId?: string | null;
  onReplyCreated: (result: CreateCommentMutationResult) => void;
  onCommentEdited: (updated: CommentNodeDto) => void;
  onRepliesDisabledToggled: (updated: CommentNodeDto) => void;
  onCommentDeleted: (result: DeleteCommentMutationResult) => void;
  onCommentLikeUpdated: (commentId: string, liked: boolean, likesCount: number) => void;
}

export function CommentItem({
  comment,
  postId,
  isAuthenticated,
  viewer,
  highlightedCommentId = null,
  onReplyCreated,
  onCommentEdited,
  onRepliesDisabledToggled,
  onCommentDeleted,
  onCommentLikeUpdated,
}: CommentItemProps) {
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [isSubmittingReply, setIsSubmittingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(comment.content ?? '');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [isTogglingLock, setIsTogglingLock] = useState(false);
  const [isTogglingLike, setIsTogglingLike] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const signInHref = `/auth/sign-in?callbackUrl=${encodeURIComponent(`/posts/${postId}#comments`)}`;
  const hasMenuActions =
    !comment.isDeleted &&
    (comment.canEdit || comment.canDelete || comment.canToggleRepliesDisabled);
  const canSubmitReply = !isSubmittingReply && replyText.trim().length > 0;
  const authorFirstName =
    comment.author?.name.trim().split(/\s+/)[0] || comment.author?.username || 'user';

  function resizeReplyTextarea(el: HTMLTextAreaElement | null) {
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 104)}px`;
  }

  async function handleToggleLike() {
    if (!isAuthenticated || isTogglingLike || comment.isDeleted) {
      return;
    }

    const previousLiked = comment.viewerHasLiked;
    const previousCount = comment.likesCount;
    const nextLiked = !previousLiked;
    const optimisticCount = Math.max(0, previousCount + (nextLiked ? 1 : -1));

    setActionError(null);
    setIsTogglingLike(true);
    onCommentLikeUpdated(comment.id, nextLiked, optimisticCount);

    try {
      const response = await fetch(`/api/comments/${comment.id}/like`, {
        method: nextLiked ? 'POST' : 'DELETE',
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<CommentLikeMutationResult> & { error?: { message?: string } })
        | null;

      if (
        !response.ok ||
        typeof payload?.liked !== 'boolean' ||
        typeof payload?.likesCount !== 'number'
      ) {
        onCommentLikeUpdated(comment.id, previousLiked, previousCount);
        setActionError(payload?.error?.message ?? 'Could not update like. Please try again.');
        return;
      }

      onCommentLikeUpdated(comment.id, payload.liked, payload.likesCount);
    } catch {
      onCommentLikeUpdated(comment.id, previousLiked, previousCount);
      setActionError('Network error while updating like. Please try again.');
    } finally {
      setIsTogglingLike(false);
    }
  }

  async function handleToggleRepliesDisabled() {
    if (!isAuthenticated || isTogglingLock || !comment.canToggleRepliesDisabled) {
      return;
    }

    setActionError(null);
    setIsTogglingLock(true);

    try {
      const response = await fetch(`/api/comments/${comment.id}/replies-disabled`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repliesDisabled: !comment.repliesDisabled }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<ToggleRepliesDisabledMutationResult> & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload?.comment) {
        setActionError(payload?.error?.message ?? 'Could not update reply settings.');
        return;
      }

      onRepliesDisabledToggled(payload.comment);
    } catch {
      setActionError('Network error while updating reply settings.');
    } finally {
      setIsTogglingLock(false);
    }
  }

  async function handleSaveEdit(event: FormEvent) {
    event.preventDefault();
    const trimmed = editText.trim();
    if (!trimmed) {
      setEditError('Comment cannot be empty.');
      return;
    }
    if (trimmed.length > LIMITS.COMMENT_CONTENT_MAX_LENGTH) {
      setEditError(`Comment must be at most ${LIMITS.COMMENT_CONTENT_MAX_LENGTH} characters.`);
      return;
    }

    setEditError(null);
    setIsSavingEdit(true);

    try {
      const response = await fetch(`/api/comments/${comment.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: trimmed }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<EditCommentMutationResult> & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload?.comment) {
        setEditError(payload?.error?.message ?? 'Could not save comment changes.');
        return;
      }

      onCommentEdited(payload.comment);
      setIsEditing(false);
    } catch {
      setEditError('Network error while saving changes.');
    } finally {
      setIsSavingEdit(false);
    }
  }

  async function submitReply() {
    if (isSubmittingReply) {
      return;
    }
    const trimmed = replyText.trim();
    if (!trimmed) {
      setReplyError('Reply cannot be empty.');
      return;
    }
    if (trimmed.length > LIMITS.COMMENT_CONTENT_MAX_LENGTH) {
      setReplyError(`Reply must be at most ${LIMITS.COMMENT_CONTENT_MAX_LENGTH} characters.`);
      return;
    }

    setReplyError(null);
    setIsSubmittingReply(true);

    try {
      const response = await fetch(`/api/posts/${postId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: trimmed,
          parentCommentId: comment.id,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<CreateCommentMutationResult> & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload?.comment || typeof payload.postCommentsCount !== 'number') {
        setReplyError(payload?.error?.message ?? 'Could not post reply.');
        return;
      }

      onReplyCreated({
        comment: payload.comment,
        postCommentsCount: payload.postCommentsCount,
      });
      setReplyText('');
      if (replyTextareaRef.current) {
        replyTextareaRef.current.style.height = 'auto';
      }
      setReplyOpen(false);
    } catch {
      setReplyError('Network error while posting reply.');
    } finally {
      setIsSubmittingReply(false);
    }
  }

  function handleSubmitReply(event: FormEvent) {
    event.preventDefault();
    void submitReply();
  }

  function handleReplyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSubmitReply) {
        void submitReply();
      }
    } else if (event.key === 'Escape') {
      setReplyOpen(false);
      setReplyError(null);
    }
  }

  const hasFloatingLikes = comment.likesCount > 0 && !isEditing;
  const isHighlighted =
    Boolean(highlightedCommentId) &&
    highlightedCommentId!.toLowerCase() === comment.id.toLowerCase();

  return (
    <div
      id={`comment-${comment.id}`}
      data-testid={`comment-item-${comment.id}`}
      data-depth={comment.depth}
      data-highlighted={isHighlighted ? 'true' : undefined}
      className="min-w-0 scroll-mt-24"
    >
      {comment.isDeleted ? (
        <div
          data-testid={`comment-deleted-${comment.id}`}
          className={cn(
            'inline-block rounded-[18px] border border-dashed border-border bg-secondary/40 px-3.5 py-2 text-xs italic text-muted-foreground transition-all duration-700',
            isHighlighted && 'bg-primary/10 ring-2 ring-primary/40',
          )}
        >
          [Comment deleted]
        </div>
      ) : (
        <div className="flex min-w-0 items-start gap-2">
          {comment.author ? (
            <Link
              href={`/u/${comment.author.username}`}
              className="mt-0.5 shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className={comment.depth === 1 ? 'size-8' : 'size-7'}>
                {comment.author.image ? (
                  <AvatarImage src={comment.author.image} alt={comment.author.name} />
                ) : null}
                <AvatarFallback className="text-[11px]">
                  {getUserInitials(comment.author.name, comment.author.username)}
                </AvatarFallback>
              </Avatar>
            </Link>
          ) : null}

          <div className="min-w-0 flex-1">
            {/* Messenger / Facebook Fit-Width Bubble + Side Options Menu */}
            <div className="group flex max-w-full items-center gap-1">
              <div className={cn('relative min-w-0', isEditing ? 'w-full' : 'w-fit max-w-full')}>
                <div
                  className={cn(
                    'rounded-[18px] px-3 py-2 transition-all duration-700',
                    isHighlighted
                      ? 'bg-primary/15 ring-2 ring-primary/50 shadow-sm'
                      : 'bg-secondary/80',
                    isEditing && 'w-full',
                  )}
                >
                  {comment.author ? (
                    <Link
                      href={`/u/${comment.author.username}`}
                      className="block truncate text-[13px] font-semibold leading-tight text-foreground hover:underline"
                    >
                      {comment.author.name}
                    </Link>
                  ) : null}

                  {isEditing ? (
                    <form
                      onSubmit={(event) => void handleSaveEdit(event)}
                      className="mt-1.5 space-y-2"
                      data-testid={`edit-comment-form-${comment.id}`}
                    >
                      <textarea
                        value={editText}
                        onChange={(event) => setEditText(event.target.value)}
                        maxLength={LIMITS.COMMENT_CONTENT_MAX_LENGTH}
                        rows={2}
                        aria-label="Edit comment text"
                        data-testid={`edit-comment-input-${comment.id}`}
                        className="w-full resize-none rounded-xl border border-input bg-card px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      />
                      {editError ? (
                        <p role="alert" className="text-xs text-destructive">
                          {editError}
                        </p>
                      ) : null}
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isSavingEdit}
                          onClick={() => {
                            setIsEditing(false);
                            setEditError(null);
                          }}
                          className="h-7 px-2.5 text-xs"
                        >
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          size="sm"
                          disabled={isSavingEdit || editText.trim().length === 0}
                          data-testid={`save-edit-comment-${comment.id}`}
                          className="h-7 px-3 text-xs"
                        >
                          {isSavingEdit ? (
                            <>
                              <Loader2 className="mr-1 size-3 animate-spin" aria-hidden="true" />
                              Saving...
                            </>
                          ) : (
                            'Save'
                          )}
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px] leading-snug text-foreground">
                      {comment.content}
                    </p>
                  )}

                  {comment.repliesDisabled ? (
                    <p
                      data-testid={`comment-replies-disabled-badge-${comment.id}`}
                      className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-background/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
                    >
                      <Lock className="size-3" aria-hidden="true" />
                      <span>
                        {comment.isReplyLockedForViewer
                          ? 'Replies disabled'
                          : 'Replies disabled for others'}
                      </span>
                    </p>
                  ) : comment.effectiveRepliesDisabled && comment.isReplyLockedForViewer ? (
                    <p
                      data-testid={`comment-thread-locked-badge-${comment.id}`}
                      className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-muted-foreground"
                    >
                      <Lock className="size-3" aria-hidden="true" />
                      <span>Replies disabled on thread</span>
                    </p>
                  ) : null}
                </div>

                {/* Authentic Facebook Floating Like Pill (bottom-right of bubble) */}
                {hasFloatingLikes ? (
                  <span
                    data-testid={`comment-likes-count-${comment.id}`}
                    className="absolute -bottom-2.5 right-1 inline-flex items-center gap-1 rounded-full border border-border/60 bg-card px-1.5 py-0.5 text-[11px] font-medium leading-none text-muted-foreground shadow-xs"
                  >
                    <span className="inline-flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <ThumbsUp className="size-2.5 fill-current" aria-hidden="true" />
                    </span>
                    <span>{comment.likesCount}</span>
                    <span className="sr-only">
                      {' '}
                      {comment.likesCount === 1 ? 'like' : 'likes'}
                    </span>
                  </span>
                ) : (
                  <span
                    data-testid={`comment-likes-count-${comment.id}`}
                    className="sr-only"
                  >
                    {comment.likesCount} {comment.likesCount === 1 ? 'like' : 'likes'}
                  </span>
                )}
              </div>

              {hasMenuActions && !isEditing ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Comment options"
                      data-testid={`comment-options-${comment.id}`}
                      className="size-7 shrink-0 rounded-full text-muted-foreground opacity-80 transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus-visible:opacity-100"
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {comment.canEdit ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          setEditText(comment.content ?? '');
                          setEditError(null);
                          setIsEditing(true);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden="true" />
                        <span>Edit comment</span>
                      </DropdownMenuItem>
                    ) : null}

                    {comment.canToggleRepliesDisabled ? (
                      <DropdownMenuItem
                        disabled={isTogglingLock}
                        onSelect={() => void handleToggleRepliesDisabled()}
                      >
                        {comment.repliesDisabled ? (
                          <>
                            <LockOpen className="size-4" aria-hidden="true" />
                            <span>Enable replies</span>
                          </>
                        ) : (
                          <>
                            <Lock className="size-4" aria-hidden="true" />
                            <span>Disable replies</span>
                          </>
                        )}
                      </DropdownMenuItem>
                    ) : null}

                    {comment.canDelete ? (
                      <DropdownMenuItem
                        onSelect={() => setDeleteOpen(true)}
                        className="text-destructive focus:text-destructive"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                        <span>Delete comment</span>
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>

            {actionError ? (
              <p role="alert" className="mt-1 pl-3 text-xs text-destructive">
                {actionError}
              </p>
            ) : null}

            {/* Compact Facebook Action Row: "2m  Like  Reply  Edited" */}
            <div
              className={cn(
                'flex flex-wrap items-center gap-3 pl-3 text-[12px] text-muted-foreground',
                hasFloatingLikes ? 'mt-2' : 'mt-1',
              )}
            >
              <time dateTime={comment.createdAt} className="text-[11px] text-muted-foreground">
                {formatPostTimestamp(comment.createdAt)}
              </time>

              {isAuthenticated ? (
                <button
                  type="button"
                  aria-pressed={comment.viewerHasLiked}
                  aria-label={comment.viewerHasLiked ? 'Unlike comment' : 'Like comment'}
                  data-testid={`comment-like-${comment.id}`}
                  disabled={isTogglingLike}
                  onClick={() => void handleToggleLike()}
                  className={cn(
                    'font-semibold transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    comment.viewerHasLiked ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {comment.viewerHasLiked ? 'Liked' : 'Like'}
                </button>
              ) : (
                <Link
                  href={signInHref}
                  className="font-semibold text-muted-foreground transition-colors hover:text-foreground hover:underline"
                >
                  Like
                </Link>
              )}

              {!comment.isReplyLockedForViewer ? (
                isAuthenticated ? (
                  <button
                    type="button"
                    data-testid={`comment-reply-trigger-${comment.id}`}
                    onClick={() => {
                      setReplyError(null);
                      setReplyOpen((prev) => !prev);
                    }}
                    className="font-semibold text-muted-foreground transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Reply
                  </button>
                ) : (
                  <Link
                    href={signInHref}
                    className="font-semibold text-muted-foreground transition-colors hover:text-foreground hover:underline"
                  >
                    Reply
                  </Link>
                )
              ) : null}

              {comment.editedAt ? (
                <span aria-label="Edited comment" className="text-[11px] text-muted-foreground">
                  Edited
                </span>
              ) : null}
            </div>

            {/* Messenger / Facebook Inline Pill Reply Composer */}
            {replyOpen && isAuthenticated && !comment.isReplyLockedForViewer ? (
              <form
                onSubmit={handleSubmitReply}
                data-testid={`reply-form-${comment.id}`}
                className="mt-2 space-y-1"
              >
                <div className="flex items-end gap-2">
                  {viewer ? (
                    <Avatar className="mb-0.5 size-7 shrink-0">
                      {viewer.image ? <AvatarImage src={viewer.image} alt={viewer.name} /> : null}
                      <AvatarFallback className="text-[10px]">
                        {getUserInitials(viewer.name, viewer.username)}
                      </AvatarFallback>
                    </Avatar>
                  ) : null}

                  <div className="flex min-h-9 min-w-0 flex-1 items-end gap-1 rounded-[18px] bg-secondary/80 py-1 pl-3 pr-1 transition-colors focus-within:bg-secondary focus-within:ring-2 focus-within:ring-ring">
                    <textarea
                      ref={replyTextareaRef}
                      value={replyText}
                      onChange={(event) => {
                        setReplyText(event.target.value);
                        resizeReplyTextarea(event.target);
                      }}
                      onKeyDown={handleReplyKeyDown}
                      maxLength={LIMITS.COMMENT_CONTENT_MAX_LENGTH}
                      rows={1}
                      placeholder={`Reply to ${authorFirstName}...`}
                      aria-label={`Reply to ${comment.author?.name ?? 'comment'}`}
                      data-testid={`reply-input-${comment.id}`}
                      className="max-h-24 min-h-[24px] w-full resize-none border-0 bg-transparent py-0.5 text-sm leading-snug text-foreground placeholder:text-muted-foreground focus:outline-none"
                    />

                    <button
                      type="submit"
                      disabled={!canSubmitReply}
                      aria-label="Send reply"
                      title="Reply"
                      data-testid={`reply-submit-${comment.id}`}
                      className={cn(
                        'inline-flex size-7 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        canSubmitReply
                          ? 'text-primary hover:bg-primary/10'
                          : 'cursor-not-allowed text-muted-foreground/45',
                      )}
                    >
                      {isSubmittingReply ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <SendHorizontal className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between pl-9 text-[11px] text-muted-foreground">
                  <span>
                    {comment.depth === 3
                      ? `Replying to @${comment.author?.username ?? 'user'} (thread)`
                      : 'Press Enter to reply'}
                  </span>
                  <button
                    type="button"
                    disabled={isSubmittingReply}
                    onClick={() => {
                      setReplyOpen(false);
                      setReplyError(null);
                    }}
                    className="font-medium hover:text-foreground hover:underline"
                  >
                    Cancel
                  </button>
                </div>

                {replyError ? (
                  <p role="alert" className="pl-9 text-xs text-destructive">
                    {replyError}
                  </p>
                ) : null}
              </form>
            ) : null}
          </div>
        </div>
      )}

      {comment.replies.length > 0 ? (
        <div
          className={cn(
            'mt-2.5 space-y-2.5 border-l border-border/70 pl-3 sm:pl-3.5',
            comment.depth === 1 ? 'ml-4' : 'ml-3',
          )}
        >
          {comment.replies.map((reply) => (
            <CommentItem
              key={reply.id}
              comment={reply}
              postId={postId}
              isAuthenticated={isAuthenticated}
              viewer={viewer}
              highlightedCommentId={highlightedCommentId}
              onReplyCreated={onReplyCreated}
              onCommentEdited={onCommentEdited}
              onRepliesDisabledToggled={onRepliesDisabledToggled}
              onCommentDeleted={onCommentDeleted}
              onCommentLikeUpdated={onCommentLikeUpdated}
            />
          ))}
        </div>
      ) : null}

      {comment.canDelete ? (
        <DeleteCommentDialog
          commentId={comment.id}
          hasReplies={comment.replies.length > 0}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onDeleted={onCommentDeleted}
        />
      ) : null}
    </div>
  );
}
