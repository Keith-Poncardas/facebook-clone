'use client';

import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { LIMITS } from '@repo/shared';
import { Loader2, MessageSquare, SendHorizontal } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  appendTopLevelComments,
  applyCommentDeleteToTree,
  applyRepliesDisabledToSubtree,
  type CommentNodeDto,
  type CreateCommentMutationResult,
  type DeleteCommentMutationResult,
  insertCommentIntoTree,
  type PaginatedCommentsResponse,
  updateCommentInTree,
  updateCommentLikeInTree,
} from '@/lib/comment-types';
import { getUserInitials } from '@/lib/initials';
import { cn } from '@/lib/utils';
import { CommentItem } from './comment-item';

export interface CommentViewerSummary {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface CommentSectionProps {
  postId: string;
  initialComments: PaginatedCommentsResponse;
  initialFocusedCommentId?: string | null;
  viewer: CommentViewerSummary | null;
  onCommentsCountChange?: (newCount: number) => void;
}

function extractHashCommentId(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const hash = window.location.hash;
  if (!hash.startsWith('#comment-')) {
    return null;
  }
  const id = decodeURIComponent(hash.slice('#comment-'.length)).trim();
  return id.length > 0 ? id : null;
}

export function CommentSection({
  postId,
  initialComments,
  initialFocusedCommentId = null,
  viewer,
  onCommentsCountChange,
}: CommentSectionProps) {
  const [comments, setComments] = useState<CommentNodeDto[]>(initialComments.items);
  const [nextCursor, setNextCursor] = useState<string | null>(initialComments.nextCursor);
  const [totalCount, setTotalCount] = useState<number>(initialComments.totalCommentsCount);
  const [highlightedCommentId, setHighlightedCommentId] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Locate, smoothly scroll to, and briefly highlight deep-linked comments (#comment-<id> or ?comment=<id>).
  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    let rafId: number | null = null;

    const focusAndHighlight = (rawTargetId: string | null) => {
      if (!rawTargetId) {
        return;
      }
      const targetEl = document.getElementById(`comment-${rawTargetId}`);
      if (!targetEl) {
        return;
      }

      setHighlightedCommentId(rawTargetId);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      rafId = window.requestAnimationFrame(() => {
        if (typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });

      if (clearTimer !== null) {
        clearTimeout(clearTimer);
      }
      clearTimer = setTimeout(() => {
        setHighlightedCommentId((current) => (current === rawTargetId ? null : current));
      }, 3_200);
    };

    const initialTarget = extractHashCommentId() ?? initialFocusedCommentId;
    focusAndHighlight(initialTarget);

    const onHashChange = () => {
      focusAndHighlight(extractHashCommentId());
    };
    window.addEventListener('hashchange', onHashChange);

    return () => {
      window.removeEventListener('hashchange', onHashChange);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (clearTimer !== null) {
        clearTimeout(clearTimer);
      }
    };
  }, [initialFocusedCommentId]);

  const isAuthenticated = Boolean(viewer);
  const signInHref = `/auth/sign-in?callbackUrl=${encodeURIComponent(`/posts/${postId}#comments`)}`;
  const canSubmit = !isSubmitting && draft.trim().length > 0;

  function syncTotalCount(nextCount: number) {
    setTotalCount(nextCount);
    onCommentsCountChange?.(nextCount);
  }

  function resizeComposer(el: HTMLTextAreaElement | null) {
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  async function submitTopLevelComment() {
    if (!viewer || isSubmitting) {
      return;
    }

    const trimmed = draft.trim();
    if (!trimmed) {
      setSubmitError('Comment cannot be empty.');
      return;
    }
    if (trimmed.length > LIMITS.COMMENT_CONTENT_MAX_LENGTH) {
      setSubmitError(`Comment must be at most ${LIMITS.COMMENT_CONTENT_MAX_LENGTH} characters.`);
      return;
    }

    setSubmitError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch(`/api/posts/${postId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: trimmed }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<CreateCommentMutationResult> & { error?: { message?: string } })
        | null;

      if (!response.ok || !payload?.comment || typeof payload.postCommentsCount !== 'number') {
        setSubmitError(payload?.error?.message ?? 'Could not post comment. Please try again.');
        return;
      }

      setComments((prev) => insertCommentIntoTree(prev, payload.comment!));
      syncTotalCount(payload.postCommentsCount);
      setDraft('');
      if (composerRef.current) {
        composerRef.current.style.height = 'auto';
      }
    } catch {
      setSubmitError('Network error while posting comment. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleCreateTopLevelComment(event: FormEvent) {
    event.preventDefault();
    void submitTopLevelComment();
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (canSubmit) {
        void submitTopLevelComment();
      }
    }
  }

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore) {
      return;
    }

    setLoadMoreError(null);
    setIsLoadingMore(true);

    try {
      const params = new URLSearchParams({ cursor: nextCursor });
      const response = await fetch(`/api/posts/${postId}/comments?${params.toString()}`);
      const payload = (await response.json().catch(() => null)) as
        | (Partial<PaginatedCommentsResponse> & { error?: { message?: string } })
        | null;

      if (!response.ok || !Array.isArray(payload?.items)) {
        setLoadMoreError(payload?.error?.message ?? 'Could not load more comments.');
        return;
      }

      setComments((prev) => appendTopLevelComments(prev, payload.items!));
      setNextCursor(payload.nextCursor ?? null);
      if (typeof payload.totalCommentsCount === 'number') {
        syncTotalCount(payload.totalCommentsCount);
      }
    } catch {
      setLoadMoreError('Network error while loading more comments.');
    } finally {
      setIsLoadingMore(false);
    }
  }

  function handleReplyCreated(result: CreateCommentMutationResult) {
    setComments((prev) => insertCommentIntoTree(prev, result.comment));
    syncTotalCount(result.postCommentsCount);
  }

  function handleCommentEdited(updated: CommentNodeDto) {
    setComments((prev) => updateCommentInTree(prev, updated));
  }

  function handleRepliesDisabledToggled(updated: CommentNodeDto) {
    setComments((prev) => applyRepliesDisabledToSubtree(prev, updated, viewer?.id ?? null));
  }

  function handleCommentDeleted(result: DeleteCommentMutationResult) {
    setComments((prev) => applyCommentDeleteToTree(prev, result));
    syncTotalCount(result.postCommentsCount);
  }

  function handleCommentLikeUpdated(commentId: string, liked: boolean, likesCount: number) {
    setComments((prev) => updateCommentLikeInTree(prev, commentId, liked, likesCount));
  }

  const remainingChars = LIMITS.COMMENT_CONTENT_MAX_LENGTH - draft.length;

  return (
    <section id="comments" aria-label="Comments" data-testid="comment-section">
      <Card className="overflow-hidden border-border bg-card shadow-xs">
        <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
          <CardTitle as="h2" className="flex items-center gap-2 text-sm font-semibold sm:text-base">
            <MessageSquare className="size-4 text-primary" aria-hidden="true" />
            <span>Comments</span>
            <span
              data-testid="comments-section-count"
              className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
            >
              {totalCount}
            </span>
          </CardTitle>
        </CardHeader>

        <CardContent className="space-y-4 px-4 py-3.5">
          {/* Facebook / Messenger Pill Comment Composer */}
          {viewer ? (
            <form
              onSubmit={handleCreateTopLevelComment}
              data-testid="comment-composer-form"
              className="space-y-1.5"
            >
              <div className="flex items-end gap-2">
                <Avatar className="mb-1 size-8 shrink-0">
                  {viewer.image ? <AvatarImage src={viewer.image} alt={viewer.name} /> : null}
                  <AvatarFallback className="text-xs">
                    {getUserInitials(viewer.name, viewer.username)}
                  </AvatarFallback>
                </Avatar>

                <div className="flex min-h-10 min-w-0 flex-1 items-end gap-1.5 rounded-[20px] bg-secondary/80 py-1 pl-3.5 pr-1.5 transition-colors focus-within:bg-secondary focus-within:ring-2 focus-within:ring-ring">
                  <textarea
                    ref={composerRef}
                    id="comment-composer-input"
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                      resizeComposer(event.target);
                    }}
                    onKeyDown={handleComposerKeyDown}
                    maxLength={LIMITS.COMMENT_CONTENT_MAX_LENGTH}
                    rows={1}
                    placeholder={`Comment as ${viewer.name.trim().split(/\s+/)[0] || viewer.username}...`}
                    aria-label="Write a comment"
                    data-testid="comment-composer-input"
                    className="max-h-28 min-h-[28px] w-full resize-none border-0 bg-transparent py-1 text-sm leading-snug text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />

                  <button
                    type="submit"
                    disabled={!canSubmit}
                    aria-label="Post comment"
                    title="Comment"
                    data-testid="comment-composer-submit"
                    className={cn(
                      'inline-flex size-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      canSubmit
                        ? 'text-primary hover:bg-primary/10'
                        : 'cursor-not-allowed text-muted-foreground/45',
                    )}
                  >
                    {isSubmitting ? (
                      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <SendHorizontal className="size-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {remainingChars <= 200 ? (
                <p
                  className={cn(
                    'pl-10 text-right text-[11px]',
                    remainingChars < 50 ? 'font-medium text-destructive' : 'text-muted-foreground',
                  )}
                >
                  {draft.length}/{LIMITS.COMMENT_CONTENT_MAX_LENGTH}
                </p>
              ) : null}

              {submitError ? (
                <p role="alert" className="pl-10 text-xs text-destructive">
                  {submitError}
                </p>
              ) : null}
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-secondary/60 px-4 py-3 text-sm">
              <span className="text-muted-foreground">
                Sign in to comment, reply, or like comments.
              </span>
              <Button asChild size="sm" className="rounded-full px-4">
                <Link href={signInHref}>Sign in</Link>
              </Button>
            </div>
          )}

          {/* Nested Comment Threads */}
          {comments.length === 0 ? (
            <p
              data-testid="comments-empty-state"
              className="py-6 text-center text-sm text-muted-foreground"
            >
              No comments yet. Be the first to share your thoughts.
            </p>
          ) : (
            <div className="space-y-3.5">
              {comments.map((comment) => (
                <CommentItem
                  key={comment.id}
                  comment={comment}
                  postId={postId}
                  isAuthenticated={isAuthenticated}
                  viewer={viewer}
                  highlightedCommentId={highlightedCommentId}
                  onReplyCreated={handleReplyCreated}
                  onCommentEdited={handleCommentEdited}
                  onRepliesDisabledToggled={handleRepliesDisabledToggled}
                  onCommentDeleted={handleCommentDeleted}
                  onCommentLikeUpdated={handleCommentLikeUpdated}
                />
              ))}
            </div>
          )}

          {loadMoreError ? (
            <p role="alert" className="text-center text-xs text-destructive">
              {loadMoreError}
            </p>
          ) : null}

          {nextCursor ? (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="load-more-comments"
                disabled={isLoadingMore}
                onClick={() => void handleLoadMore()}
                className="text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                {isLoadingMore ? (
                  <>
                    <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                    Loading comments...
                  </>
                ) : (
                  'View more comments'
                )}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}
