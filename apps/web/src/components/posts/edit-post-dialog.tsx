'use client';

import { type ChangeEvent, type FormEvent, useId, useRef, useState } from 'react';
import { LIMITS, type PostVisibility } from '@repo/shared';
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { POST_VISIBILITY_OPTIONS, type PostDto } from '@/lib/post-types';
import { type UploadedPostImage, uploadPostImagesSequentially } from '@/lib/upload-client';
import { cn } from '@/lib/utils';

export interface EditPostDialogProps {
  post: PostDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (updated: PostDto) => void;
}

function EditPostForm({
  post,
  onClose,
  onSaved,
}: {
  post: PostDto;
  onClose: () => void;
  onSaved: (updated: PostDto) => void;
}) {
  const [content, setContent] = useState(post.content ?? '');
  const [visibility, setVisibility] = useState<PostVisibility>(post.visibility);
  const [images, setImages] = useState<UploadedPostImage[]>(() =>
    post.media.map((m) => ({
      id: m.id,
      secureUrl: m.secureUrl,
      mimeType: m.mimeType,
      width: m.width,
      height: m.height,
    })),
  );
  const [isUploading, setIsUploading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaId = useId();
  const visibilityId = useId();

  const trimmedLength = content.trim().length;
  const isOverLimit = content.length > LIMITS.POST_CONTENT_MAX_LENGTH;
  const canSave =
    !isUploading &&
    !isSaving &&
    !isOverLimit &&
    (trimmedLength > 0 || images.length > 0 || post.isShare);

  async function handleFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (selected.length === 0) {
      return;
    }

    setError(null);
    setIsUploading(true);

    try {
      const { errors } = await uploadPostImagesSequentially(selected, {
        currentCount: images.length,
        onUploaded: (uploaded) => {
          setImages((prev) =>
            prev.length < LIMITS.POST_MAX_IMAGES ? [...prev, uploaded] : prev,
          );
        },
      });
      if (errors.length > 0) {
        setError(errors[0]!);
      }
    } finally {
      setIsUploading(false);
    }
  }

  function handleRemoveImage(id: string) {
    setImages((prev) => prev.filter((img) => img.id !== id));
    setError(null);
  }

  function handleMoveImage(index: number, direction: -1 | 1) {
    setImages((prev) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= prev.length) {
        return prev;
      }
      const next = [...prev];
      const current = next[index]!;
      next[index] = next[targetIndex]!;
      next[targetIndex] = current;
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave) {
      return;
    }

    setError(null);
    setIsSaving(true);

    try {
      const requestBody: {
        content: string | null;
        visibility: PostVisibility;
        mediaAssetIds?: string[];
      } = {
        content: trimmedLength > 0 ? content.trim() : null,
        visibility,
      };
      if (!post.isShare) {
        requestBody.mediaAssetIds = images.map((img) => img.id);
      }

      const response = await fetch(`/api/posts/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const payload = (await response.json().catch(() => null)) as {
        post?: PostDto;
        error?: { message?: string };
      } | null;

      if (!response.ok || !payload?.post) {
        setError(payload?.error?.message ?? 'Could not save changes. Please try again.');
        return;
      }

      onSaved(payload.post);
      onClose();
    } catch {
      setError('Network error while saving changes. Please try again.');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label htmlFor={visibilityId} className="text-xs font-medium text-muted-foreground">
          Visibility
        </label>
        <select
          id={visibilityId}
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as PostVisibility)}
          disabled={isSaving}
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
          Post text
        </label>
        <textarea
          id={textareaId}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={4}
          maxLength={LIMITS.POST_CONTENT_MAX_LENGTH + 50}
          placeholder="Write something..."
          className="w-full resize-y rounded-lg border border-input bg-secondary/30 px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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

      {!post.isShare ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              Photos ({images.length}/{LIMITS.POST_MAX_IMAGES})
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              onChange={handleFilesSelected}
              className="hidden"
              aria-label="Add photos to post"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isUploading || isSaving || images.length >= LIMITS.POST_MAX_IMAGES}
              onClick={() => fileInputRef.current?.click()}
              className="gap-1.5"
            >
              {isUploading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ImagePlus className="size-3.5" aria-hidden="true" />
              )}
              Add photo
            </Button>
          </div>

          {images.length > 0 ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {images.map((img, index) => (
                <div
                  key={img.id}
                  className="relative aspect-square overflow-hidden rounded-lg border border-border bg-muted"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.secureUrl}
                    alt={`Post photo ${index + 1}`}
                    className="h-full w-full object-cover"
                  />
                  <div className="absolute inset-x-1 top-1 flex items-center justify-between gap-1">
                    <div className="flex gap-1">
                      {index > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleMoveImage(index, -1)}
                          aria-label={`Move photo ${index + 1} left`}
                          className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                        >
                          <ArrowLeft className="size-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                      {index < images.length - 1 ? (
                        <button
                          type="button"
                          onClick={() => handleMoveImage(index, 1)}
                          aria-label={`Move photo ${index + 1} right`}
                          className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                        >
                          <ArrowRight className="size-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(img.id)}
                      aria-label={`Remove photo ${index + 1}`}
                      className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-destructive"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canSave}>
          {isSaving ? (
            <>
              <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              Saving...
            </>
          ) : (
            'Save changes'
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EditPostDialog({ post, open, onOpenChange, onSaved }: EditPostDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit post</DialogTitle>
          <DialogDescription>
            {post.isShare
              ? 'Update your commentary or change audience visibility.'
              : 'Update your post text, change audience visibility, or manage attached photos.'}
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <EditPostForm
            key={`${post.id}-${post.updatedAt}`}
            post={post}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
