'use client';

import { type FormEvent, useId, useState } from 'react';
import { LIMITS, type PostVisibility } from '@repo/shared';
import { Loader2, Share2 } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { getUserInitials } from '@/lib/initials';
import {
  formatPostTimestamp,
  POST_VISIBILITY_OPTIONS,
  type SharedPostPreviewDto,
  type SharePostMutationResult,
} from '@/lib/post-types';
import { cn } from '@/lib/utils';

export interface SharePostDialogProps {
  target: SharedPostPreviewDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onShared: (result: SharePostMutationResult) => void;
}

function SharePostForm({
  target,
  onClose,
  onShared,
}: {
  target: SharedPostPreviewDto;
  onClose: () => void;
  onShared: (result: SharePostMutationResult) => void;
}) {
  const [content, setContent] = useState('');
  const [visibility, setVisibility] = useState<PostVisibility>('PUBLIC');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textareaId = useId();
  const visibilityId = useId();

  const isOverLimit = content.length > LIMITS.POST_CONTENT_MAX_LENGTH;
  const canSubmit = !isSubmitting && !isOverLimit;
  const initials = getUserInitials(target.author.name, target.author.username);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const trimmed = content.trim();
      const response = await fetch(`/api/posts/${target.id}/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: trimmed.length > 0 ? trimmed : null,
          visibility,
        }),
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<SharePostMutationResult> & { error?: { message?: string } })
        | null;

      if (
        !response.ok ||
        !payload?.post ||
        !payload.sharedOriginalPostId ||
        typeof payload.originalSharesCount !== 'number'
      ) {
        setError(payload?.error?.message ?? 'Could not share this post. Please try again.');
        return;
      }

      onShared({
        post: payload.post,
        sharedOriginalPostId: payload.sharedOriginalPostId,
        originalSharesCount: payload.originalSharesCount,
      });
      onClose();
    } catch {
      setError('Network error while sharing post. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={visibilityId} className="text-xs font-medium text-muted-foreground">
          Audience
        </label>
        <select
          id={visibilityId}
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as PostVisibility)}
          disabled={isSubmitting}
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {POST_VISIBILITY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value} className="bg-background text-foreground">
              {opt.label} — {opt.description}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={textareaId} className="text-xs font-medium text-muted-foreground">
          Add commentary (optional)
        </label>
        <textarea
          id={textareaId}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
          maxLength={LIMITS.POST_CONTENT_MAX_LENGTH + 50}
          placeholder="Say something about this post..."
          disabled={isSubmitting}
          className="w-full resize-y rounded-lg border border-input bg-secondary/30 px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <p
          className={cn(
            'text-right text-xs',
            isOverLimit ? 'font-medium text-destructive' : 'text-muted-foreground',
          )}
        >
          {content.length.toLocaleString()} / {LIMITS.POST_CONTENT_MAX_LENGTH.toLocaleString()}
        </p>
      </div>

      {/* Compact preview of the original public post */}
      <div className="space-y-2 rounded-xl border border-border bg-secondary/20 p-3">
        <div className="flex items-center gap-2">
          <Avatar className="size-7">
            {target.author.image ? (
              <AvatarImage src={target.author.image} alt={target.author.name} />
            ) : null}
            <AvatarFallback className="text-[11px]">{initials}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="truncate text-xs font-semibold text-foreground">{target.author.name}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              @{target.author.username} · {formatPostTimestamp(target.createdAt)}
            </p>
          </div>
        </div>
        {target.content ? (
          <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-foreground">
            {target.content}
          </p>
        ) : null}
        {target.media.length > 0 ? (
          <p className="text-[11px] text-muted-foreground">
            {target.media.length} attached {target.media.length === 1 ? 'photo' : 'photos'}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSubmit} className="gap-1.5">
          {isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              Sharing...
            </>
          ) : (
            <>
              <Share2 className="size-4" aria-hidden="true" />
              Share post
            </>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function SharePostDialog({
  target,
  open,
  onOpenChange,
  onShared,
}: SharePostDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share post</DialogTitle>
          <DialogDescription>
            Repost this public post to your feed or add your own thoughts.
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <SharePostForm
            key={target.id}
            target={target}
            onClose={() => onOpenChange(false)}
            onShared={onShared}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
