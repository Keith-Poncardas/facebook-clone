'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { type DeleteCommentMutationResult } from '@/lib/comment-types';

export interface DeleteCommentDialogProps {
  commentId: string;
  hasReplies: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (result: DeleteCommentMutationResult) => void;
}

export function DeleteCommentDialog({
  commentId,
  hasReplies,
  open,
  onOpenChange,
  onDeleted,
}: DeleteCommentDialogProps) {
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirmDelete() {
    setError(null);
    setIsDeleting(true);

    try {
      const response = await fetch(`/api/comments/${commentId}`, {
        method: 'DELETE',
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<DeleteCommentMutationResult> & { error?: { message?: string } })
        | null;

      if (!response.ok || (payload?.mode !== 'HARD_DELETED' && payload?.mode !== 'SOFT_DELETED')) {
        setError(payload?.error?.message ?? 'Could not delete comment. Please try again.');
        return;
      }

      onOpenChange(false);
      onDeleted(payload as DeleteCommentMutationResult);
    } catch {
      setError('Network error while deleting comment. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete comment?</DialogTitle>
          <DialogDescription>
            {hasReplies
              ? 'This comment has replies, so its text will be replaced with "[Comment deleted]" while keeping existing replies visible.'
              : 'This permanently deletes the comment. This action cannot be undone.'}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isDeleting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid={`confirm-delete-comment-${commentId}`}
            onClick={() => void handleConfirmDelete()}
            disabled={isDeleting}
          >
            {isDeleting ? (
              <>
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                Deleting...
              </>
            ) : (
              'Delete comment'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
