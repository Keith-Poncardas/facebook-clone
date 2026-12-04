'use client';

import * as React from 'react';
import { LIMITS } from '@repo/shared';
import { Check, Heart, Loader2, Send } from 'lucide-react';
import Link from 'next/link';
import {
  type ReplyToStoryResponseDto,
  type StoryAuthorDto,
  type StoryItemDto,
  type ToggleStoryHeartResponseDto,
} from '@/lib/story-types';
import { cn } from '@/lib/utils';

export interface StoryInteractionFooterProps {
  story: StoryItemDto;
  author: StoryAuthorDto;
  setPaused: (paused: boolean) => void;
  onStoryHearted?: (
    storyId: string,
    authorId: string,
    hearted: boolean,
    heartCount: number,
  ) => void;
  onCloseViewer?: () => void;
}

function createClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getFirstName(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first && first.length > 0 ? first : fullName;
}

/**
 * Non-author interactive bottom bar for `StoryViewer`:
 * - Inline Story Reply input (auto-pauses slideshow on focus/typing, retry-safe `clientRequestId`,
 *   subtle `"Reply sent"` confirmation with quick link to Messenger thread).
 * - Per-story Heart toggle button with optimistic feedback & rollback on failure.
 */
export function StoryInteractionFooter({
  story,
  author,
  setPaused,
  onStoryHearted,
  onCloseViewer,
}: StoryInteractionFooterProps) {
  const [replyDraft, setReplyDraft] = React.useState('');
  const [isSendingReply, setIsSendingReply] = React.useState(false);
  const [replyError, setReplyError] = React.useState<string | null>(null);
  const [sentConversationId, setSentConversationId] = React.useState<string | null>(null);

  const [optimisticHeart, setOptimisticHeart] = React.useState<{
    hearted: boolean;
    heartCount: number;
  } | null>(null);
  const [isTogglingHeart, setIsTogglingHeart] = React.useState(false);
  const [heartError, setHeartError] = React.useState<string | null>(null);

  const pendingRequestIdRef = React.useRef<string | null>(null);
  const pausedByComposerRef = React.useRef(false);
  const sentTimerRef = React.useRef<number | null>(null);

  const displayedHearted = optimisticHeart?.hearted ?? story.viewerHasHearted;
  const displayedHeartCount = optimisticHeart?.heartCount ?? story.heartCount;

  React.useEffect(() => {
    return () => {
      if (sentTimerRef.current !== null) {
        window.clearTimeout(sentTimerRef.current);
        sentTimerRef.current = null;
      }
      if (pausedByComposerRef.current) {
        pausedByComposerRef.current = false;
        setPaused(false);
      }
    };
  }, [setPaused]);

  const handleInputFocus = () => {
    pausedByComposerRef.current = true;
    setPaused(true);
    setReplyError(null);
  };

  const handleInputBlur = () => {
    if (replyDraft.trim().length === 0 && !isSendingReply && pausedByComposerRef.current) {
      pausedByComposerRef.current = false;
      setPaused(false);
    }
  };

  const handleDraftChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = event.target.value;
    setReplyDraft(nextValue);
    // Any meaningful edit generates a fresh idempotency key on the next submit.
    pendingRequestIdRef.current = null;
    if (replyError) {
      setReplyError(null);
    }
  };

  const handleToggleHeart = async () => {
    if (isTogglingHeart) {
      return;
    }

    const previousHearted = displayedHearted;
    const previousCount = displayedHeartCount;
    const nextHearted = !previousHearted;
    const nextCount = Math.max(0, previousCount + (nextHearted ? 1 : -1));

    setHeartError(null);
    setIsTogglingHeart(true);
    setOptimisticHeart({ hearted: nextHearted, heartCount: nextCount });

    try {
      const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}/heart`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<ToggleStoryHeartResponseDto> & { error?: { message?: string } })
        | null;

      if (
        !response.ok ||
        typeof payload?.hearted !== 'boolean' ||
        typeof payload.heartCount !== 'number'
      ) {
        setOptimisticHeart(null);
        setHeartError(payload?.error?.message ?? 'Could not update reaction.');
        return;
      }

      setOptimisticHeart({ hearted: payload.hearted, heartCount: payload.heartCount });
      onStoryHearted?.(story.id, story.authorId, payload.hearted, payload.heartCount);
    } catch {
      setOptimisticHeart(null);
      setHeartError('Network error while updating reaction.');
    } finally {
      setIsTogglingHeart(false);
    }
  };

  const handleSubmitReply = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = replyDraft.trim();
    if (!trimmed || isSendingReply) {
      return;
    }

    const clientRequestId = pendingRequestIdRef.current ?? createClientRequestId();
    pendingRequestIdRef.current = clientRequestId;

    setReplyError(null);
    setSentConversationId(null);
    setIsSendingReply(true);
    pausedByComposerRef.current = true;
    setPaused(true);

    try {
      const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}/reply`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          body: trimmed,
          clientRequestId,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<ReplyToStoryResponseDto> & { error?: { message?: string } })
        | null;

      if (!response.ok || typeof payload?.conversationId !== 'string') {
        setReplyError(payload?.error?.message ?? 'Could not send reply.');
        return;
      }

      pendingRequestIdRef.current = null;
      setReplyDraft('');
      setSentConversationId(payload.conversationId);

      if (sentTimerRef.current !== null) {
        window.clearTimeout(sentTimerRef.current);
      }
      sentTimerRef.current = window.setTimeout(() => {
        setSentConversationId(null);
        sentTimerRef.current = null;
      }, 4500);

      if (pausedByComposerRef.current) {
        pausedByComposerRef.current = false;
        setPaused(false);
      }
    } catch {
      setReplyError('Network error while sending reply. Try again.');
    } finally {
      setIsSendingReply(false);
    }
  };

  const activeError = replyError ?? heartError;
  const firstName = getFirstName(author.name);
  const canSubmit = replyDraft.trim().length > 0 && !isSendingReply;

  return (
    <div
      data-testid="story-interaction-footer"
      className="space-y-2"
      onClick={(event) => event.stopPropagation()}
    >
      {sentConversationId ? (
        <div
          role="status"
          data-testid="story-reply-sent-toast"
          className="flex items-center justify-between gap-2 rounded-full bg-emerald-600/90 px-3.5 py-1.5 text-xs font-medium text-white shadow-md backdrop-blur-sm"
        >
          <span className="inline-flex items-center gap-1.5">
            <Check className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Reply sent</span>
          </span>
          <Link
            href={`/messages?c=${encodeURIComponent(sentConversationId)}`}
            prefetch={false}
            onClick={() => onCloseViewer?.()}
            className="underline underline-offset-2 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            View chat
          </Link>
        </div>
      ) : null}

      {activeError ? (
        <p
          role="alert"
          data-testid="story-interaction-error"
          className="rounded-xl bg-rose-600/90 px-3 py-1.5 text-xs font-medium text-white shadow-sm backdrop-blur-sm"
        >
          {activeError}
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        <form
          onSubmit={(event) => void handleSubmitReply(event)}
          data-testid="story-reply-form"
          className="relative flex min-w-0 flex-1 items-center"
        >
          <input
            type="text"
            value={replyDraft}
            onChange={handleDraftChange}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            maxLength={LIMITS.MESSAGE_BODY_MAX_LENGTH}
            disabled={isSendingReply}
            aria-label={`Reply to ${author.name}'s story`}
            placeholder={`Reply to ${firstName}...`}
            data-testid="story-reply-input"
            className="h-11 w-full rounded-full border border-white/30 bg-black/45 pl-4 pr-11 text-sm text-white placeholder:text-white/70 backdrop-blur-md transition-colors focus:border-white/70 focus:bg-black/65 focus:outline-none focus:ring-2 focus:ring-white/40 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!canSubmit}
            aria-label="Send story reply"
            data-testid="story-reply-submit"
            className={cn(
              'absolute right-1.5 inline-flex size-8 items-center justify-center rounded-full transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white',
              canSubmit
                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                : 'pointer-events-none text-white/40 opacity-50',
            )}
          >
            {isSendingReply ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="size-4" aria-hidden="true" />
            )}
          </button>
        </form>

        <button
          type="button"
          onClick={() => void handleToggleHeart()}
          disabled={isTogglingHeart}
          aria-label={displayedHearted ? 'Remove heart reaction' : 'Heart this story'}
          aria-pressed={displayedHearted}
          data-testid="story-heart-button"
          data-hearted={displayedHearted ? 'true' : 'false'}
          className={cn(
            'inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 text-xs font-semibold backdrop-blur-md transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-70',
            displayedHearted
              ? 'border-rose-400/60 bg-rose-500/25 text-rose-400 hover:bg-rose-500/35'
              : 'border-white/30 bg-black/45 text-white hover:bg-black/65',
          )}
        >
          <Heart
            className={cn(
              'size-5 transition-transform',
              displayedHearted && 'scale-110 fill-rose-500 text-rose-500',
            )}
            aria-hidden="true"
          />
          {displayedHeartCount > 0 ? (
            <span data-testid="story-heart-count" className="pr-0.5 tabular-nums text-white">
              {displayedHeartCount}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
