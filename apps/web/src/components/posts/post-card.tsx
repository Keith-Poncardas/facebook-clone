'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Globe,
  Link2,
  Lock,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Repeat2,
  Share2,
  ThumbsUp,
  Trash2,
  Users,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getUserInitials } from '@/lib/initials';
import {
  formatPostTimestamp,
  POST_VISIBILITY_MAP,
  type PostDto,
  type PostLikeMutationResult,
  resolveShareableTarget,
  type SharePostMutationResult,
} from '@/lib/post-types';
import { cn } from '@/lib/utils';
import { DeletePostDialog } from './delete-post-dialog';
import { EditPostDialog } from './edit-post-dialog';
import { PostPhotoGrid } from './post-photo-grid';
import { SharePostDialog } from './share-post-dialog';
import { SharedPostEmbed } from './shared-post-embed';

export interface PostCardProps {
  post: PostDto;
  isAuthenticated?: boolean;
  onUpdated?: (updated: PostDto) => void;
  onDeleted?: (postId: string) => void;
  onShared?: (result: SharePostMutationResult) => void;
  showDetailLink?: boolean;
}

function VisibilityBadge({ visibility }: { visibility: PostDto['visibility'] }) {
  const meta = POST_VISIBILITY_MAP[visibility];
  const Icon = visibility === 'FRIENDS' ? Users : visibility === 'ONLY_ME' ? Lock : Globe;

  return (
    <span
      title={meta.description}
      className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground"
    >
      <Icon className="size-3" aria-hidden="true" />
      <span>{meta.shortLabel}</span>
    </span>
  );
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function PostCard({
  post,
  isAuthenticated = false,
  onUpdated,
  onDeleted,
  onShared,
  showDetailLink = true,
}: PostCardProps) {
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [likeOverride, setLikeOverride] = useState<{
    postId: string;
    liked: boolean;
    likesCount: number;
  } | null>(null);
  const [isTogglingLike, setIsTogglingLike] = useState(false);
  const [likeError, setLikeError] = useState<string | null>(null);

  const initials = getUserInitials(post.author.name, post.author.username);
  const timestampLabel = formatPostTimestamp(post.createdAt);
  const postHref = `/posts/${post.id}`;
  const signInHref = `/auth/sign-in?callbackUrl=${encodeURIComponent(postHref)}`;

  const activeLikeOverride = likeOverride && likeOverride.postId === post.id ? likeOverride : null;
  const isLiked = activeLikeOverride ? activeLikeOverride.liked : post.viewerHasLiked;
  const likesCount = activeLikeOverride ? activeLikeOverride.likesCount : post.counts.likes;
  const shareTarget = resolveShareableTarget(post);

  async function handleToggleLike() {
    if (!isAuthenticated || isTogglingLike) {
      return;
    }

    const previousOverride = activeLikeOverride;
    const targetLiked = !isLiked;
    const optimisticCount = Math.max(0, likesCount + (targetLiked ? 1 : -1));

    setLikeError(null);
    setIsTogglingLike(true);
    setLikeOverride({
      postId: post.id,
      liked: targetLiked,
      likesCount: optimisticCount,
    });

    try {
      const response = await fetch(`/api/posts/${post.id}/like`, {
        method: targetLiked ? 'POST' : 'DELETE',
      });

      const payload = (await response.json().catch(() => null)) as
        | (Partial<PostLikeMutationResult> & { error?: { message?: string } })
        | null;

      if (
        !response.ok ||
        typeof payload?.liked !== 'boolean' ||
        typeof payload?.likesCount !== 'number'
      ) {
        setLikeOverride(previousOverride);
        setLikeError(payload?.error?.message ?? 'Could not update like. Please try again.');
        return;
      }

      setLikeOverride({
        postId: post.id,
        liked: payload.liked,
        likesCount: payload.likesCount,
      });
      onUpdated?.({
        ...post,
        viewerHasLiked: payload.liked,
        counts: {
          ...post.counts,
          likes: payload.likesCount,
        },
      });
    } catch {
      setLikeOverride(previousOverride);
      setLikeError('Network error while updating like. Please try again.');
    } finally {
      setIsTogglingLike(false);
    }
  }

  async function handleCopyLink() {
    const shareUrl =
      typeof window !== 'undefined' ? `${window.location.origin}${postHref}` : postHref;
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <Card data-testid={`post-card-${post.id}`}>
      <CardContent className="space-y-3 p-4">
        {/* Header */}
        <header className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href={`/u/${post.author.username}`}
              className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Avatar className="size-10">
                {post.author.image ? (
                  <AvatarImage src={post.author.image} alt={post.author.name} />
                ) : null}
                <AvatarFallback>{initials}</AvatarFallback>
              </Avatar>
            </Link>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <Link
                  href={`/u/${post.author.username}`}
                  className="truncate text-sm font-semibold text-foreground hover:underline"
                >
                  {post.author.name}
                </Link>
                <span className="truncate text-xs text-muted-foreground">
                  @{post.author.username}
                </span>
                {post.isShare ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <Repeat2 className="size-3" aria-hidden="true" />
                    <span>shared a post</span>
                  </span>
                ) : null}
              </div>

              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {showDetailLink ? (
                  <Link href={postHref} className="hover:underline">
                    <time dateTime={post.createdAt}>{timestampLabel}</time>
                  </Link>
                ) : (
                  <time dateTime={post.createdAt}>{timestampLabel}</time>
                )}
                {post.editedAt ? (
                  <span aria-label="Edited post" className="text-[11px]">
                    · Edited
                  </span>
                ) : null}
                <VisibilityBadge visibility={post.visibility} />
              </div>
            </div>
          </div>

          {post.isAuthor ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Post options"
                  className="size-9 shrink-0 rounded-full text-muted-foreground"
                >
                  <MoreHorizontal className="size-5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setEditOpen(true)}>
                  <Pencil className="size-4" aria-hidden="true" />
                  <span>Edit post</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => setDeleteOpen(true)}
                  className="text-destructive focus:text-destructive"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                  <span>Delete post</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </header>

        {/* Body */}
        {post.content ? (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
            {post.content}
          </p>
        ) : null}

        {/* Photo Grid (Original Posts) */}
        {post.media.length > 0 ? (
          <PostPhotoGrid media={post.media} authorName={post.author.name} />
        ) : null}

        {/* Embedded Shared Post Card (Repost / Quote-Share) */}
        {post.isShare && post.sharedPost ? (
          <SharedPostEmbed sharedPost={post.sharedPost} />
        ) : null}

        {/* Engagement Counts Summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-4">
            <span data-testid={`post-likes-count-${post.id}`} className="inline-flex items-center gap-1">
              <ThumbsUp
                className={cn('size-3.5', isLiked && 'fill-primary text-primary')}
                aria-hidden="true"
              />
              <span>
                {likesCount} {likesCount === 1 ? 'like' : 'likes'}
              </span>
            </span>
            {showDetailLink ? (
              <Link
                href={`${postHref}#comments`}
                data-testid={`post-comments-count-${post.id}`}
                className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
              >
                <MessageCircle className="size-3.5" aria-hidden="true" />
                <span>{post.counts.comments}</span>
              </Link>
            ) : (
              <span
                data-testid={`post-comments-count-${post.id}`}
                className="inline-flex items-center gap-1"
              >
                <MessageCircle className="size-3.5" aria-hidden="true" />
                <span>{post.counts.comments}</span>
              </span>
            )}
            <span data-testid={`post-shares-count-${post.id}`} className="inline-flex items-center gap-1">
              <Share2 className="size-3.5" aria-hidden="true" />
              <span>
                {post.counts.shares} {post.counts.shares === 1 ? 'share' : 'shares'}
              </span>
            </span>
          </div>

          {showDetailLink ? (
            <Link href={postHref} className="font-medium hover:text-foreground hover:underline">
              View post
            </Link>
          ) : null}
        </div>

        {likeError ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
            {likeError}
          </p>
        ) : null}

        {/* Interactive Action Bar */}
        <footer className="grid grid-cols-4 gap-1 border-t border-border pt-2">
          {isAuthenticated ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={isLiked}
              aria-label={isLiked ? 'Unlike post' : 'Like post'}
              disabled={isTogglingLike}
              onClick={() => void handleToggleLike()}
              className={cn(
                'h-9 gap-1 px-1.5 text-xs font-medium sm:gap-1.5 sm:px-2',
                isLiked ? 'text-primary hover:text-primary' : 'text-muted-foreground',
              )}
            >
              <ThumbsUp
                className={cn('size-4 shrink-0', isLiked && 'fill-current')}
                aria-hidden="true"
              />
              <span>{isLiked ? 'Liked' : 'Like'}</span>
            </Button>
          ) : (
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <Link href={signInHref}>
                <ThumbsUp className="size-4 shrink-0" aria-hidden="true" />
                <span>Like</span>
              </Link>
            </Button>
          )}

          {showDetailLink ? (
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <Link href={`${postHref}#comments`}>
                <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>Comment</span>
              </Link>
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                const el = document.getElementById('comment-composer-input');
                if (el) {
                  el.focus();
                } else {
                  document.getElementById('comments')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
              <span>Comment</span>
            </Button>
          )}

          {isAuthenticated ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!shareTarget}
              title={
                shareTarget
                  ? 'Repost or quote-share this public post'
                  : 'Only public posts can be shared'
              }
              onClick={() => {
                if (shareTarget) {
                  setShareOpen(true);
                }
              }}
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <Share2 className="size-4 shrink-0" aria-hidden="true" />
              <span>Share</span>
            </Button>
          ) : shareTarget ? (
            <Button
              asChild
              variant="ghost"
              size="sm"
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <Link href={signInHref}>
                <Share2 className="size-4 shrink-0" aria-hidden="true" />
                <span>Share</span>
              </Link>
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled
              title="Only public posts can be shared"
              className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
            >
              <Share2 className="size-4 shrink-0" aria-hidden="true" />
              <span>Share</span>
            </Button>
          )}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={copied ? 'Copied link' : 'Copy link'}
            onClick={() => void handleCopyLink()}
            className="h-9 gap-1 px-1.5 text-xs font-medium text-muted-foreground sm:gap-1.5 sm:px-2"
          >
            {copied ? (
              <>
                <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span className="text-primary">Copied</span>
              </>
            ) : (
              <>
                <Link2 className="size-4 shrink-0" aria-hidden="true" />
                <span>
                  Copy<span className="hidden sm:inline"> link</span>
                </span>
              </>
            )}
          </Button>
        </footer>
      </CardContent>

      {post.isAuthor ? (
        <>
          <EditPostDialog
            post={post}
            open={editOpen}
            onOpenChange={setEditOpen}
            onSaved={(updated) => onUpdated?.(updated)}
          />
          <DeletePostDialog
            postId={post.id}
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            onDeleted={(deletedId) => onDeleted?.(deletedId)}
          />
        </>
      ) : null}

      {isAuthenticated && shareTarget ? (
        <SharePostDialog
          target={shareTarget}
          open={shareOpen}
          onOpenChange={setShareOpen}
          onShared={(result) => onShared?.(result)}
        />
      ) : null}
    </Card>
  );
}
