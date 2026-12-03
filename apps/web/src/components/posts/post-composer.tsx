'use client';

import {
  type ChangeEvent,
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { LIMITS, type PostVisibility } from '@repo/shared';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Images,
  Loader2,
  Lock,
  Users,
  X,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { getUserInitials } from '@/lib/initials';
import { POST_VISIBILITY_OPTIONS, type PostDto } from '@/lib/post-types';
import { type UploadedPostImage, uploadPostImagesSequentially } from '@/lib/upload-client';
import { cn } from '@/lib/utils';

export interface PostComposerUser {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface PostComposerProps {
  user: PostComposerUser;
  onPostCreated?: (post: PostDto) => void;
  placeholder?: string;
}

const DESKTOP_MEDIA_QUERY = '(min-width: 640px)';

function subscribeDesktopMediaQuery(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mql.addEventListener('change', onStoreChange);
  return () => mql.removeEventListener('change', onStoreChange);
}

function getDesktopMediaSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

function getDesktopServerSnapshot(): boolean {
  return true;
}

function VisibilityIcon({ visibility }: { visibility: PostVisibility }) {
  if (visibility === 'FRIENDS') {
    return <Users className="size-3.5 shrink-0" aria-hidden="true" />;
  }
  if (visibility === 'ONLY_ME') {
    return <Lock className="size-3.5 shrink-0" aria-hidden="true" />;
  }
  return <Globe className="size-3.5 shrink-0" aria-hidden="true" />;
}

export function PostComposer({ user, onPostCreated, placeholder }: PostComposerProps) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState('');
  const [visibility, setVisibility] = useState<PostVisibility>('PUBLIC');
  const [images, setImages] = useState<UploadedPostImage[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDesktop = useSyncExternalStore(
    subscribeDesktopMediaQuery,
    getDesktopMediaSnapshot,
    getDesktopServerSnapshot,
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingPhotoPickerRef = useRef(false);
  const visibilitySelectId = useId();
  const textareaId = useId();

  const firstName = user.name.trim().split(/\s+/)[0] || user.username;
  const promptText = placeholder ?? `What's on your mind, ${firstName}?`;
  const trimmedLength = content.trim().length;
  const rawLength = content.length;
  const isOverLimit = rawLength > LIMITS.POST_CONTENT_MAX_LENGTH;
  const canSubmit =
    !isUploading && !isSubmitting && !isOverLimit && (trimmedLength > 0 || images.length > 0);
  const useLargeType = images.length === 0 && rawLength < 110;

  useEffect(() => {
    if (!open) {
      return;
    }

    if (pendingPhotoPickerRef.current) {
      pendingPhotoPickerRef.current = false;
      const timer = window.setTimeout(() => {
        fileInputRef.current?.click();
      }, 60);
      return () => window.clearTimeout(timer);
    }

    const frame = window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  function resizeTextarea(el: HTMLTextAreaElement | null) {
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.max(120, Math.min(el.scrollHeight, 320))}px`;
  }

  function handleOpenModal() {
    setError(null);
    setOpen(true);
  }

  function handleOpenWithPhotoPicker() {
    setError(null);
    pendingPhotoPickerRef.current = true;
    setOpen(true);
  }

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
    if (!canSubmit) {
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: trimmedLength > 0 ? content.trim() : null,
          visibility,
          mediaAssetIds: images.map((img) => img.id),
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        post?: PostDto;
        error?: { message?: string };
      } | null;

      if (!response.ok || !payload?.post) {
        setError(payload?.error?.message ?? 'Could not publish your post. Please try again.');
        return;
      }

      setContent('');
      setImages([]);
      setVisibility('PUBLIC');
      setOpen(false);
      onPostCreated?.(payload.post);
    } catch {
      setError('Network error while publishing post. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  }

  const initials = getUserInitials(user.name, user.username);
  const triggerLabel = trimmedLength > 0 ? content.trim() : promptText;

  return (
    <>
      {/* Facebook-style Compact Single-Row Feed/Profile Composer Bar */}
      <Card className="overflow-hidden border-border bg-card shadow-xs">
        <CardContent className="flex items-center gap-2.5 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3">
          <Avatar className="size-10 shrink-0">
            {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
            <AvatarFallback>{initials}</AvatarFallback>
          </Avatar>

          <button
            type="button"
            data-testid="post-composer-trigger"
            onClick={handleOpenModal}
            aria-label={promptText}
            className="flex h-10 min-w-0 flex-1 items-center rounded-full border border-border/70 bg-secondary/55 px-4 text-left text-sm transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              className={cn(
                'truncate',
                trimmedLength > 0 ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {triggerLabel}
            </span>
          </button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="post-composer-photo-trigger"
            aria-label="Add photos to a new post"
            title="Photo"
            onClick={handleOpenWithPhotoPicker}
            className="size-10 shrink-0 rounded-full text-emerald-600 hover:bg-emerald-500/10 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400"
          >
            <Images className="size-5" aria-hidden="true" />
          </Button>
        </CardContent>
      </Card>

      {/* Authentic Facebook "Create post" Modal: Full-Screen Mobile Sheet / Centered Desktop Dialog */}
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!isSubmitting) {
            setOpen(nextOpen);
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          data-testid="post-composer-dialog"
          className="inset-0 left-0 top-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[90dvh] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border sm:border-border"
        >
          <form
            onSubmit={handleSubmit}
            aria-label="Create a post"
            className="flex min-h-0 flex-1 flex-col"
          >
            {/* Modal Header */}
            <div className="relative flex h-14 shrink-0 items-center justify-between border-b border-border px-3 sm:justify-center sm:px-4">
              {!isDesktop ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isSubmitting}
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                  className="size-10 shrink-0 rounded-full"
                >
                  <ArrowLeft className="size-5" aria-hidden="true" />
                </Button>
              ) : null}

              <DialogTitle className="text-base font-bold text-foreground sm:text-lg">
                Create post
              </DialogTitle>
              <DialogDescription className="sr-only">
                Write a post, choose who can see it, and optionally attach up to four photos.
              </DialogDescription>

              {!isDesktop ? (
                <Button
                  type="submit"
                  size="sm"
                  disabled={!canSubmit}
                  className="h-9 rounded-lg px-4 text-sm font-semibold"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                      Posting...
                    </>
                  ) : (
                    'Post'
                  )}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={isSubmitting}
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                  className="absolute right-3 top-1/2 size-9 -translate-y-1/2 rounded-full bg-secondary text-muted-foreground hover:bg-secondary/80 hover:text-foreground"
                >
                  <X className="size-5" aria-hidden="true" />
                </Button>
              )}
            </div>

            {/* Scrollable Body: Author + Audience Pill + Borderless Textarea + Photos */}
            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              <div className="flex items-center gap-3">
                <Avatar className="size-11 shrink-0">
                  {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                  <AvatarFallback>{initials}</AvatarFallback>
                </Avatar>

                <div className="min-w-0 flex-1 space-y-1">
                  <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
                  <div className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-foreground">
                    <VisibilityIcon visibility={visibility} />
                    <label htmlFor={visibilitySelectId} className="sr-only">
                      Post visibility
                    </label>
                    <select
                      id={visibilitySelectId}
                      value={visibility}
                      onChange={(e) => setVisibility(e.target.value as PostVisibility)}
                      disabled={isSubmitting}
                      aria-label="Post visibility"
                      className="cursor-pointer bg-transparent pr-1 text-xs font-semibold text-foreground focus:outline-none"
                    >
                      {POST_VISIBILITY_OPTIONS.map((opt) => (
                        <option
                          key={opt.value}
                          value={opt.value}
                          className="bg-background text-foreground"
                        >
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label htmlFor={textareaId} className="sr-only">
                  Post content
                </label>
                <textarea
                  ref={textareaRef}
                  id={textareaId}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                    resizeTextarea(e.target);
                  }}
                  rows={4}
                  maxLength={LIMITS.POST_CONTENT_MAX_LENGTH + 50}
                  placeholder={promptText}
                  className={cn(
                    'min-h-[120px] w-full resize-none border-0 bg-transparent p-0 leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none',
                    useLargeType ? 'text-xl sm:text-2xl' : 'text-base',
                  )}
                />

                {rawLength > LIMITS.POST_CONTENT_MAX_LENGTH - 500 ? (
                  <p
                    className={cn(
                      'text-right text-xs',
                      isOverLimit ? 'font-medium text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {rawLength.toLocaleString()} / {LIMITS.POST_CONTENT_MAX_LENGTH.toLocaleString()}
                  </p>
                ) : null}
              </div>

              {images.length > 0 ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {images.map((img, index) => (
                    <div
                      key={img.id}
                      className="group relative aspect-square overflow-hidden rounded-xl border border-border bg-muted"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={img.secureUrl}
                        alt={`Attached image ${index + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <div className="absolute inset-x-1 top-1 flex items-center justify-between gap-1">
                        <div className="flex gap-1">
                          {index > 0 ? (
                            <button
                              type="button"
                              onClick={() => handleMoveImage(index, -1)}
                              aria-label={`Move image ${index + 1} left`}
                              className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                            >
                              <ArrowLeft className="size-3.5" aria-hidden="true" />
                            </button>
                          ) : null}
                          {index < images.length - 1 ? (
                            <button
                              type="button"
                              onClick={() => handleMoveImage(index, 1)}
                              aria-label={`Move image ${index + 1} right`}
                              className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
                            >
                              <ArrowRight className="size-3.5" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveImage(img.id)}
                          aria-label={`Remove image ${index + 1}`}
                          className="inline-flex size-7 items-center justify-center rounded-full bg-black/70 text-white hover:bg-destructive"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {error ? (
                <p
                  role="alert"
                  className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>

            {/* Pinned Bottom Controls: "Add to your post" Photo Bar (+ Full-Width Post button on Desktop) */}
            <div className="shrink-0 space-y-3 border-t border-border bg-card px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:border-t-0 sm:pb-4 sm:pt-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                onChange={handleFilesSelected}
                className="hidden"
                aria-label="Upload post images"
              />

              <div className="flex items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-2">
                <span className="text-sm font-medium text-foreground">
                  Add to your post
                  {images.length > 0 ? (
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      ({images.length}/{LIMITS.POST_MAX_IMAGES})
                    </span>
                  ) : null}
                </span>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isUploading || isSubmitting || images.length >= LIMITS.POST_MAX_IMAGES}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={`Photo (${images.length}/${LIMITS.POST_MAX_IMAGES})`}
                  className="h-9 gap-1.5 rounded-lg px-2.5 text-emerald-600 hover:bg-emerald-500/10 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400"
                >
                  {isUploading ? (
                    <Loader2 className="size-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Images className="size-5" aria-hidden="true" />
                  )}
                  <span className="text-xs font-semibold">
                    Photo{images.length > 0 ? ` (${images.length}/${LIMITS.POST_MAX_IMAGES})` : ''}
                  </span>
                </Button>
              </div>

              {isDesktop ? (
                <Button
                  type="submit"
                  disabled={!canSubmit}
                  className="h-10 w-full rounded-lg text-sm font-semibold"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
                      Posting...
                    </>
                  ) : (
                    'Post'
                  )}
                </Button>
              ) : null}
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
