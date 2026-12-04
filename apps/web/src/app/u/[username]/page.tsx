import { getDb } from '@repo/db';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { PublicHeader } from '@/components/layout/public-header';
import { ProfileView } from '@/components/profile/profile-view';
import { getServerSession } from '@/lib/auth-guards';
import { getUnreadMessagesCount } from '@/lib/messaging';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { listUserPosts } from '@/lib/posts';
import { getPublicProfileByUsername } from '@/lib/profiles';
import { buildProfileMetadata } from '@/lib/seo';
import { getViewerRelationship } from '@/lib/social-relationships';
import { getStoryRingStatusMap } from '@/lib/story-rings';

export const dynamic = 'force-dynamic';

interface ProfilePageProps {
  params: Promise<{ username: string }>;
}

export async function generateMetadata({ params }: ProfilePageProps): Promise<Metadata> {
  const { username } = await params;
  const profile = await getPublicProfileByUsername(username);
  return buildProfileMetadata(profile);
}

export default async function UserProfilePage({ params }: ProfilePageProps) {
  const { username } = await params;
  const [profile, session] = await Promise.all([
    getPublicProfileByUsername(username),
    getServerSession(),
  ]);

  if (!profile) {
    notFound();
  }

  const db = getDb();
  const isOwnProfile = Boolean(session && session.user.id === profile.id);

  if (session) {
    const [
      initialRelationship,
      initialTimeline,
      unreadMessagesCount,
      unreadNotificationsCount,
      storyRingMap,
    ] = await Promise.all([
      isOwnProfile ? Promise.resolve(null) : getViewerRelationship(db, session.user.id, profile.id),
      listUserPosts({ db }, profile.username, session.user.id, { limit: 10 }),
      getUnreadMessagesCount(db, session.user.id),
      getServerUnreadNotificationsCount(db, session.user.id),
      getStoryRingStatusMap(db, session.user.id, [profile.id]),
    ]);
    const initialStoryRingStatus = storyRingMap[profile.id] ?? 'none';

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
        <ProfileView
          profile={profile}
          isOwnProfile={isOwnProfile}
          isAuthenticated={true}
          initialRelationship={initialRelationship}
          initialStoryRingStatus={initialStoryRingStatus}
          composerUser={isOwnProfile ? shellUser : null}
          initialPosts={initialTimeline.items}
          initialNextCursor={initialTimeline.nextCursor}
        />
      </AppShell>
    );
  }

  const initialTimeline = await listUserPosts({ db }, profile.username, null, { limit: 10 });

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
      <PublicHeader />
      <main id="main-content" className="mx-auto w-full max-w-2xl flex-1 px-4 py-6 sm:px-6">
        <ProfileView
          profile={profile}
          isOwnProfile={false}
          isAuthenticated={false}
          initialPosts={initialTimeline.items}
          initialNextCursor={initialTimeline.nextCursor}
        />
      </main>
    </div>
  );
}
