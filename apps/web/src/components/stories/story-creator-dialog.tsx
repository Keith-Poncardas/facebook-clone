'use client';

import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useCallback,
  useId,
  useRef,
  useState,
} from 'react';
import {
  LIMITS,
  type StoryBackground,
  type StoryType,
  type StoryVisibility,
} from '@repo/shared';
import {
  AlertCircle,
  Globe,
  ImagePlus,
  Loader2,
  Lock,
  RefreshCw,
  Trash2,
  Type,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  type CreateStoryResponseDto,
  STORY_BACKGROUND_PRESETS,
  type StoryItemDto,
} from '@/lib/story-types';
import { type UploadedPostImage, uploadStoryImage } from '@/lib/upload-client';
import { cn } from '@/lib/utils';
import { getStoryBackgroundPreset } from './story-preset-utils';

export interface StoryCreatorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ownActiveCount: number;
  maxActiveStories: number;
  hasOwnStories: boolean;
  onStoryCreated: (story: StoryItemDto, activeCount: number) => void;
  onOpenOwnStories?: () => void;
}

const STORY_ACCEPT_ATTR = 'image/jpeg,image/png,image/webp';

export function StoryCreatorDialog({
  open,
  onOpenChange,
  ownActiveCount,
  maxActiveStories,
  hasOwnStories,
  onStoryCreated,
  onOpenOwnStories,
}: StoryCreatorDialogProps) {
  const [mode, setMode] = useState<StoryType>('IMAGE');
  const [visibility, setVisibility] = useState<StoryVisibility>('PUBLIC');
  const [uploadedImage, setUploadedImage] = useState<UploadedPostImage | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [textContent, setTextContent] = useState('');
  const [backgroundStyle, setBackgroundStyle] = useState<StoryBackground>('OCEAN_BLUE');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textAreaId = useId();
  const fileInputId = useId();

  const isAtCap = ownActiveCount >= maxActiveStories;
  const trimmedText = textContent.trim();
  const textLength = textContent.length;
  const isTextOverLimit = textLength > LIMITS.STORY_TEXT_MAX_LENGTH;
  const activePreset = getStoryBackgroundPreset(backgroundStyle);

  const canPublish =
    !isAtCap &&
    !isUploading &&
    !isSubmitting &&
    (mode === 'IMAGE'
      ? uploadedImage !== null
      : trimmedText.length > 0 && !isTextOverLimit);

  const resetForm = useCallback(() => {
    setMode('IMAGE');
    setVisibility('PUBLIC');
    setUploadedImage(null);
    setIsUploading(false);
    setIsDragOver(false);
    setTextContent('');
    setBackgroundStyle('OCEAN_BLUE');
    setIsSubmitting(false);
    setError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        resetForm();
      }
      onOpenChange(nextOpen);
    },
    [onOpenChange, resetForm],
  );

  const processSelectedFile = useCallback(async (file: File) => {
    setError(null);
    setIsUploading(true);
    try {
      const asset = await uploadStoryImage(file);
      setUploadedImage(asset);
    } catch (uploadErr) {
      setError(
        uploadErr instanceof Error
          ? uploadErr.message
          : 'Could not upload story image. Please try again.',
      );
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, []);

  const handleFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) {
        return;
      }
      void processSelectedFile(file);
    },
    [processSelectedFile],
  );

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setIsDragOver(false);
      if (isAtCap || isUploading) {
        return;
      }
      const file = event.dataTransfer.files?.[0];
      if (file) {
        void processSelectedFile(file);
      }
    },
    [isAtCap, isUploading, processSelectedFile],
  );

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!canPublish) {
        return;
      }

      setIsSubmitting(true);
      setError(null);

      try {
        const body =
          mode === 'IMAGE'
            ? {
                type: 'IMAGE' as const,
                mediaAssetId: uploadedImage!.id,
                visibility,
              }
            : {
                type: 'TEXT' as const,
                textContent: trimmedText,
                backgroundStyle,
                visibility,
              };

        const response = await fetch('/api/stories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        const payload = (await response.json().catch(() => null)) as
          | (CreateStoryResponseDto & { error?: { code?: string; message?: string } })
          | null;

        if (!response.ok || !payload?.story) {
          setError(
            payload?.error?.message ?? 'Could not publish your story. Please try again.',
          );
          return;
        }

        onStoryCreated(payload.story, payload.activeCount);
        resetForm();
        onOpenChange(false);
      } catch {
        setError('Network error while publishing your story. Please try again.');
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      backgroundStyle,
      canPublish,
      mode,
      onOpenChange,
      onStoryCreated,
      resetForm,
      trimmedText,
      uploadedImage,
      visibility,
    ],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92dvh] max-w-lg overflow-y-auto p-5 sm:p-6">
        <DialogHeader className="pr-8">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle>Create story</DialogTitle>
            <span
              data-testid="story-slot-counter"
              className={cn(
                'rounded-full px-2.5 py-0.5 text-xs font-medium',
                isAtCap
                  ? 'bg-destructive/15 text-destructive'
                  : 'bg-secondary text-secondary-foreground',
              )}
            >
              {ownActiveCount} / {maxActiveStories} active
            </span>
          </div>
          <DialogDescription>
            Share a photo or text moment that disappears automatically after 24 hours.
          </DialogDescription>
        </DialogHeader>

        {isAtCap ? (
          <div
            role="alert"
            data-testid="story-cap-alert"
            className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-foreground"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-medium text-destructive">
                  Active story limit reached ({maxActiveStories} of {maxActiveStories})
                </p>
                <p className="text-xs text-muted-foreground">
                  You can have at most {maxActiveStories} active stories at a time. Wait for an
                  existing story to expire after 24 hours, or delete one of your active stories to
                  free a slot.
                </p>
              </div>
            </div>
            {hasOwnStories && onOpenOwnStories ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  handleOpenChange(false);
                  onOpenOwnStories();
                }}
              >
                View your stories
              </Button>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          {/* Mode selector: Image-only vs Text */}
          <div
            role="tablist"
            aria-label="Story type"
            className="grid grid-cols-2 gap-1.5 rounded-xl bg-muted p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'IMAGE'}
              onClick={() => {
                setMode('IMAGE');
                setError(null);
              }}
              className={cn(
                'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors',
                mode === 'IMAGE'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <ImagePlus className="size-4" aria-hidden="true" />
              Photo story
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'TEXT'}
              onClick={() => {
                setMode('TEXT');
                setError(null);
              }}
              className={cn(
                'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors',
                mode === 'TEXT'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Type className="size-4" aria-hidden="true" />
              Text story
            </button>
          </div>

          {/* Content area: strictly image-only OR 3-preset text */}
          {mode === 'IMAGE' ? (
            <div className="space-y-2.5">
              <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept={STORY_ACCEPT_ATTR}
                onChange={handleFileChange}
                disabled={isAtCap || isUploading || isSubmitting}
                className="sr-only"
                aria-label="Upload story image"
              />

              {uploadedImage ? (
                <div className="space-y-2.5">
                  <div className="relative mx-auto aspect-[9/16] max-h-72 overflow-hidden rounded-xl border border-border bg-black">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={uploadedImage.secureUrl}
                      alt="Selected story preview"
                      className="size-full object-contain"
                    />
                  </div>
                  <div className="flex items-center justify-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isUploading || isSubmitting}
                      onClick={() => fileInputRef.current?.click()}
                      className="gap-1.5"
                    >
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                      Replace image
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isUploading || isSubmitting}
                      onClick={() => setUploadedImage(null)}
                      className="gap-1.5 text-destructive hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      Remove
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!isAtCap && !isUploading) {
                      setIsDragOver(true);
                    }
                  }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={handleDrop}
                  className={cn(
                    'flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors',
                    isDragOver
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-muted/30',
                    isAtCap && 'opacity-60',
                  )}
                >
                  <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                    {isUploading ? (
                      <Loader2 className="size-6 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="size-6" aria-hidden="true" />
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      {isUploading ? 'Uploading photo...' : 'Choose an image for your story'}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      JPEG, PNG, or WebP up to 4 MB. Image stories are photo-only.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={isAtCap || isUploading || isSubmitting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Select photo
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {/* Live 9:16 Text Story Preview */}
              <div
                data-testid="text-story-preview"
                data-background={activePreset.id}
                className={cn(
                  'mx-auto flex aspect-[9/16] max-h-64 w-full max-w-[16rem] items-center justify-center overflow-hidden rounded-xl px-5 py-6 text-center shadow-md',
                  activePreset.gradientClass,
                )}
              >
                <p
                  className={cn(
                    'max-w-full whitespace-pre-wrap break-words text-lg font-bold leading-snug tracking-tight text-white drop-shadow-sm',
                    trimmedText.length === 0 && 'opacity-70',
                  )}
                >
                  {trimmedText.length > 0 ? textContent : 'Start typing your story...'}
                </p>
              </div>

              {/* Exactly 3 Background Presets */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">
                  Background style
                </span>
                <div
                  role="group"
                  aria-label="Text story background styles"
                  className="grid grid-cols-3 gap-2"
                >
                  {STORY_BACKGROUND_PRESETS.map((preset) => {
                    const isSelected = preset.id === backgroundStyle;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={isSelected}
                        data-testid={`story-bg-${preset.id}`}
                        disabled={isAtCap || isSubmitting}
                        onClick={() => setBackgroundStyle(preset.id)}
                        className={cn(
                          'flex items-center justify-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-medium transition-all',
                          isSelected
                            ? 'border-primary ring-2 ring-primary/40 bg-card text-foreground'
                            : 'border-border bg-card/60 text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn('size-4 shrink-0 rounded-full', preset.gradientClass)}
                        />
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Textarea + Live Character Count */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor={textAreaId} className="text-xs font-medium text-muted-foreground">
                    Story text
                  </label>
                  <span
                    className={cn(
                      'text-xs tabular-nums',
                      isTextOverLimit ? 'font-semibold text-destructive' : 'text-muted-foreground',
                    )}
                  >
                    {textLength} / {LIMITS.STORY_TEXT_MAX_LENGTH}
                  </span>
                </div>
                <textarea
                  id={textAreaId}
                  rows={3}
                  maxLength={LIMITS.STORY_TEXT_MAX_LENGTH}
                  disabled={isAtCap || isSubmitting}
                  value={textContent}
                  onChange={(event) => setTextContent(event.target.value)}
                  placeholder="Share what's on your mind..."
                  className="w-full resize-none rounded-xl border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>
            </div>
          )}

          {/* Visibility selector: Public vs Private (author-only) */}
          <fieldset className="space-y-1.5" disabled={isAtCap || isSubmitting}>
            <legend className="text-xs font-medium text-muted-foreground">Who can see this</legend>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={visibility === 'PUBLIC'}
                onClick={() => setVisibility('PUBLIC')}
                className={cn(
                  'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors',
                  visibility === 'PUBLIC'
                    ? 'border-primary bg-primary/5 text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-foreground/30',
                )}
              >
                <Globe className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">Public</p>
                  <p className="text-[11px] leading-tight text-muted-foreground">
                    Anyone signed in can view
                  </p>
                </div>
              </button>

              <button
                type="button"
                aria-pressed={visibility === 'PRIVATE'}
                onClick={() => setVisibility('PRIVATE')}
                className={cn(
                  'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors',
                  visibility === 'PRIVATE'
                    ? 'border-primary bg-primary/5 text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-foreground/30',
                )}
              >
                <Lock className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">Private</p>
                  <p className="text-[11px] leading-tight text-muted-foreground">
                    Only you can view
                  </p>
                </div>
              </button>
            </div>
          </fieldset>

          {error ? (
            <div
              role="alert"
              className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              {error}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canPublish} className="gap-1.5">
              {isSubmitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Sharing...
                </>
              ) : (
                'Share story'
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
