'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { useRouter } from 'nextjs-toploader/app';
import {
  CommentSection,
  type CommentViewerSummary,
} from '@/components/comments/comment-section';
import { Button } from '@/components/ui/button';
import { type PaginatedCommentsResponse } from '@/lib/comment-types';
import { type PostDto, type SharePostMutationResult } from '@/lib/post-types';
import { PostCard } from './post-card';

export interface PostDetailViewProps {
  initialPost: PostDto;
  initialComments?: PaginatedCommentsResponse;
  initialFocusedCommentId?: string | null;
  viewer?: CommentViewerSummary | null;
  isAuthenticated?: boolean;
}

const EMPTY_COMMENTS: PaginatedCommentsResponse = {
  items: [],
  nextCursor: null,
  totalCommentsCount: 0,
};

export function PostDetailView({
  initialPost,
  initialComments = EMPTY_COMMENTS,
  initialFocusedCommentId = null,
  viewer = null,
  isAuthenticated,
}: PostDetailViewProps) {
  const router = useRouter();
  const [post, setPost] = useState<PostDto>(initialPost);
  const [sharedPostId, setSharedPostId] = useState<string | null>(null);

  const resolvedAuthenticated = isAuthenticated ?? Boolean(viewer);

  function handleDeleted() {
    router.push(`/u/${post.author.username}`);
    router.refresh();
  }

  function handleShared(result: SharePostMutationResult) {
    setSharedPostId(result.post.id);
    if (post.id === result.sharedOriginalPostId) {
      setPost((prev) => ({
        ...prev,
        counts: {
          ...prev.counts,
          shares: result.originalSharesCount,
        },
      }));
    }
  }

  function handleCommentsCountChange(newCount: number) {
    setPost((prev) => ({
      ...prev,
      counts: {
        ...prev.counts,
        comments: newCount,
      },
    }));
  }

  return (
    <div className="relative space-y-4">
      <h1 className="sr-only">
        Post by {post.author.name} (@{post.author.username})
      </h1>
      <div className="flex items-center justify-between gap-2">
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link href={`/u/${post.author.username}`}>
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>Back to {post.author.name}&apos;s profile</span>
          </Link>
        </Button>
      </div>

      {sharedPostId ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs text-foreground"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="size-4 text-primary" aria-hidden="true" />
            Post shared to your feed!
          </span>
          <Link
            href={`/posts/${sharedPostId}`}
            className="font-semibold text-primary hover:underline"
          >
            View shared post
          </Link>
        </div>
      ) : null}

      <article aria-label={`Post by ${post.author.name}`}>
        <PostCard
          post={post}
          isAuthenticated={resolvedAuthenticated}
          showDetailLink={false}
          onUpdated={(updated) => setPost(updated)}
          onDeleted={handleDeleted}
          onShared={handleShared}
        />
      </article>

      <CommentSection
        postId={post.id}
        initialComments={initialComments}
        initialFocusedCommentId={initialFocusedCommentId}
        viewer={viewer}
        onCommentsCountChange={handleCommentsCountChange}
      />
    </div>
  );
}
