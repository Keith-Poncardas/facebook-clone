import { getDb } from '@repo/db';
import { AppError } from '@repo/shared';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { StoryDeepLinkView } from '@/components/stories/story-deep-link-view';
import {
  StoryStateCard,
  type StoryStateCardVariant,
} from '@/components/stories/story-state-card';
import { requirePageSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { listDiscoverPeople } from '@/lib/search';
import { NOINDEX_ROBOTS } from '@/lib/seo';
import { getStoryById } from '@/lib/stories';
import { type StoryDetailResponseDto } from '@/lib/story-types';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Story',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

export interface StoryPageProps {
  params: Promise<{ id: string }>;
}

export default async function StoryPage({ params }: StoryPageProps) {
  const { id } = await params;
  const active = await requirePageSession(`/stories/${encodeURIComponent(id)}`);
  const db = getDb();

  let detail: StoryDetailResponseDto | null = null;
  let fallbackVariant: StoryStateCardVariant | null = null;

  try {
    detail = await getStoryById({ db }, active.user.id, id);
  } catch (error) {
    if (error instanceof AppError && [400, 403, 404, 410].includes(error.statusCode)) {
      fallbackVariant = error.statusCode === 410 ? 'expired' : 'unavailable';
    } else {
      throw error;
    }
  }

  if (detail) {
    return (
      <StoryDeepLinkView
        initialGroup={detail.group}
        initialStoryId={detail.story.id}
      />
    );
  }

  const shellUser = {
    id: active.user.id,
    name: active.user.name,
    username: active.user.username,
    image: active.user.image,
    themePreference: active.user.themePreference,
  };

  const [initialDiscover, unreadMessagesCount, unreadNotificationsCount] =
    await Promise.all([
      listDiscoverPeople({ db }, active.user.id, { limit: 5 }),
      getUnreadMessagesCount(db, active.user.id),
      getServerUnreadNotificationsCount(db, active.user.id),
    ]);

  return (
    <AppShell
      user={shellUser}
      initialDiscoverPeople={initialDiscover.items}
      unreadMessagesCount={unreadMessagesCount}
      unreadNotificationsCount={unreadNotificationsCount}
    >
      <StoryStateCard variant={fallbackVariant ?? 'unavailable'} />
    </AppShell>
  );
}
