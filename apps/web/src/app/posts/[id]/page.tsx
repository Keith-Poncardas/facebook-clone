import { getDb } from '@repo/db';
import { uuidSchema } from '@repo/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { PublicHeader } from '@/components/layout/public-header';
import { PostDetailView } from '@/components/posts/post-detail-view';
import { getServerSession } from '@/lib/auth-guards';
import { listPostComments } from '@/lib/comments';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { getPostByIdForViewer } from '@/lib/posts';
import { buildPostMetadata } from '@/lib/seo';

export const dynamic = 'force-dynamic';

interface PostDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ comment?: string | string[] }>;
}

export async function generateMetadata({ params }: PostDetailPageProps): Promise<Metadata> {
  const { id } = await params;
  const session = await getServerSession();
  const post = await getPostByIdForViewer({ db: getDb() }, id, session?.user.id ?? null);
  return buildPostMetadata(post);
}

export default async function PostDetailPage({ params, searchParams }: PostDetailPageProps) {
  const [{ id }, resolvedSearchParams, session] = await Promise.all([
    params,
    searchParams ?? Promise.resolve<{ comment?: string | string[] }>({}),
    getServerSession(),
  ]);
  const rawFocusComment = Array.isArray(resolvedSearchParams.comment)
    ? resolvedSearchParams.comment[0]
    : resolvedSearchParams.comment;
  const parsedFocusComment = rawFocusComment ? uuidSchema.safeParse(rawFocusComment) : null;
  const focusCommentId = parsedFocusComment?.success ? parsedFocusComment.data : null;

  const db = getDb();
  const viewerId = session?.user.id ?? null;
  const post = await getPostByIdForViewer({ db }, id, viewerId);

  if (!post) {
    notFound();
  }

  const [initialComments, unreadMessagesCount, unreadNotificationsCount] = await Promise.all([
    listPostComments({ db }, post.id, viewerId, { focusCommentId }),
    session ? getUnreadMessagesCount(db, session.user.id) : Promise.resolve(0),
    session ? getServerUnreadNotificationsCount(db, session.user.id) : Promise.resolve(0),
  ]);

  if (session) {
    const shellUser = {
      id: session.user.id,
      name: session.user.name,
      username: session.user.username,
      image: session.user.image,
      themePreference: session.user.themePreference,
    };

    return (
      <AppShell
        user={shellUser}
        unreadMessagesCount={unreadMessagesCount}
        unreadNotificationsCount={unreadNotificationsCount}
      >
        <PostDetailView
          initialPost={post}
          initialComments={initialComments}
          initialFocusedCommentId={focusCommentId}
          viewer={{
            id: session.user.id,
            name: session.user.name,
            username: session.user.username,
            image: session.user.image,
          }}
        />
      </AppShell>
    );
  }

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
      <PublicHeader />
      <main id="main-content" className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6">
        <PostDetailView
          initialPost={post}
          initialComments={initialComments}
          initialFocusedCommentId={focusCommentId}
          viewer={null}
        />
      </main>
    </div>
  );
}
