import type { StoryRingStatus } from '@repo/shared';
import { ProfileTimeline } from '@/components/posts/profile-timeline';
import { type PostComposerUser } from '@/components/posts/post-composer';
import { ProfileSocialPanel } from '@/components/social/profile-social-panel';
import { type PostDto } from '@/lib/post-types';
import { type PublicUserProfile } from '@/lib/profiles';
import { type ViewerRelationship } from '@/lib/social-relationships';

export interface ProfileViewProps {
  profile: PublicUserProfile;
  isOwnProfile: boolean;
  isAuthenticated: boolean;
  initialRelationship?: ViewerRelationship | null;
  initialStoryRingStatus?: StoryRingStatus;
  composerUser?: PostComposerUser | null;
  initialPosts?: PostDto[];
  initialNextCursor?: string | null;
}

export function ProfileView({
  profile,
  isOwnProfile,
  isAuthenticated,
  initialRelationship = null,
  initialStoryRingStatus = 'none',
  composerUser = null,
  initialPosts = [],
  initialNextCursor = null,
}: ProfileViewProps) {
  return (
    <div className="space-y-4">
      <ProfileSocialPanel
        profile={profile}
        isOwnProfile={isOwnProfile}
        isAuthenticated={isAuthenticated}
        initialRelationship={initialRelationship}
        initialStoryRingStatus={initialStoryRingStatus}
      />

      <ProfileTimeline
        profileUsername={profile.username}
        profileName={profile.name}
        isOwnProfile={isOwnProfile}
        isAuthenticated={isAuthenticated}
        composerUser={composerUser}
        initialPosts={initialPosts}
        initialNextCursor={initialNextCursor}
      />
    </div>
  );
}
