'use client';

import { useState } from 'react';
import type { StoryRingStatus } from '@repo/shared';
import { CalendarDays, MessageCircle, Pencil, Users } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'nextjs-toploader/app';
import { StoryAvatar } from '@/components/stories/story-avatar';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { type PublicUserProfile } from '@/lib/profiles';
import {
  type PaginatedSocialList,
  type SocialListItem,
  type ViewerRelationship,
} from '@/lib/social-relationships';
import { RelationshipActions } from './relationship-actions';
import { SocialUserRow } from './social-user-row';

type ProfileListTab = 'friends' | 'followers' | 'following';

export interface ProfileSocialPanelProps {
  profile: PublicUserProfile;
  isOwnProfile: boolean;
  isAuthenticated: boolean;
  initialRelationship?: ViewerRelationship | null;
  initialStoryRingStatus?: StoryRingStatus;
}

function formatJoinDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return 'Recently joined';
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

const LIST_LABELS: Record<ProfileListTab, { title: string; empty: string }> = {
  friends: {
    title: 'Friends',
    empty: 'No accepted friends to show yet.',
  },
  followers: {
    title: 'Followers',
    empty: 'No followers yet.',
  },
  following: {
    title: 'Following',
    empty: 'Not following anyone yet.',
  },
};

export function ProfileSocialPanel({
  profile,
  isOwnProfile,
  isAuthenticated,
  initialRelationship = null,
  initialStoryRingStatus = 'none',
}: ProfileSocialPanelProps) {
  const router = useRouter();
  const [relationship, setRelationship] = useState<ViewerRelationship | null>(initialRelationship);
  const [counts, setCounts] = useState(profile.counts);
  const [startingChat, setStartingChat] = useState(false);

  const [activeList, setActiveList] = useState<ProfileListTab | null>(null);
  const [listItems, setListItems] = useState<SocialListItem[]>([]);
  const [listNextCursor, setListNextCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listLoadingMore, setListLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const joinLabel = formatJoinDate(profile.createdAt);

  function handleProfileRelationshipChange(next: ViewerRelationship, prev: ViewerRelationship) {
    setRelationship(next);
    setCounts((current) => {
      let friendsDelta = 0;
      if (prev.friendshipStatus !== 'FRIENDS' && next.friendshipStatus === 'FRIENDS') {
        friendsDelta = 1;
      } else if (prev.friendshipStatus === 'FRIENDS' && next.friendshipStatus !== 'FRIENDS') {
        friendsDelta = -1;
      }

      let followersDelta = 0;
      if (!prev.isFollowing && next.isFollowing) {
        followersDelta = 1;
      } else if (prev.isFollowing && !next.isFollowing) {
        followersDelta = -1;
      }

      return {
        ...current,
        friends: Math.max(0, current.friends + friendsDelta),
        followers: Math.max(0, current.followers + followersDelta),
      };
    });
  }

  async function fetchSocialList(tab: ProfileListTab, cursor?: string) {
    const isAppending = Boolean(cursor);
    if (isAppending) {
      setListLoadingMore(true);
    } else {
      setListLoading(true);
      setListItems([]);
      setListNextCursor(null);
    }
    setListError(null);

    try {
      const params = new URLSearchParams({ limit: '20' });
      if (cursor) {
        params.set('cursor', cursor);
      }
      const response = await fetch(
        `/api/users/${encodeURIComponent(profile.username)}/${tab}?${params.toString()}`,
      );
      if (!response.ok) {
        setListError('Unable to load this list right now.');
        return;
      }
      const data = (await response.json()) as PaginatedSocialList;
      setListItems((prev) => (isAppending ? [...prev, ...data.items] : data.items));
      setListNextCursor(data.nextCursor);
    } catch {
      setListError('Network error while loading list.');
    } finally {
      setListLoading(false);
      setListLoadingMore(false);
    }
  }

  async function handleMessageUser() {
    if (startingChat) {
      return;
    }
    setStartingChat(true);
    try {
      const response = await fetch('/api/conversations/direct', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ recipientId: profile.id }),
      });

      if (response.ok) {
        const data = (await response.json()) as { conversation?: { id?: string } };
        if (data.conversation?.id) {
          router.push(`/messages?c=${encodeURIComponent(data.conversation.id)}`);
          return;
        }
      }
      router.push('/messages');
    } catch {
      router.push('/messages');
    } finally {
      setStartingChat(false);
    }
  }

  function handleOpenList(tab: ProfileListTab) {
    setActiveList(tab);
    void fetchSocialList(tab);
  }

  function handleListItemRelationshipChange(userId: string, next: ViewerRelationship) {
    setListItems((prev) =>
      prev.map((item) =>
        item.user.id === userId ? { ...item, relationship: next } : item,
      ),
    );
  }

  return (
    <>
      <Card>
        <CardContent className="p-5 sm:p-6">
          <div className="flex min-w-0 items-center gap-4">
            <StoryAvatar
              user={profile}
              storyRing={isAuthenticated ? initialStoryRingStatus : 'none'}
              interactive={isAuthenticated}
              avatarClassName="size-20 shrink-0 border-2 border-border sm:size-22"
              fallbackClassName="text-xl sm:text-2xl"
              testId="profile-story-avatar"
            />

            <div className="min-w-0 flex-1 space-y-1">
              <h1 className="break-words text-xl font-bold tracking-tight text-foreground sm:text-2xl">
                {profile.name}
              </h1>
              <p className="truncate text-sm text-muted-foreground">@{profile.username}</p>
              <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Joined {joinLabel}</span>
              </p>
            </div>
          </div>

          {profile.bio ? (
            <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
              {profile.bio}
            </p>
          ) : (
            <p className="mt-4 text-sm italic text-muted-foreground">No bio added yet.</p>
          )}

          {/* Unified Single-Row Profile Action Bar */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {isOwnProfile ? (
              <Button
                asChild
                variant="secondary"
                size="sm"
                className="h-10 shrink-0 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium sm:h-9"
              >
                <Link href="/settings">
                  <Pencil className="size-4" aria-hidden="true" />
                  Edit Profile
                </Link>
              </Button>
            ) : !isAuthenticated ? (
              <Button
                asChild
                size="sm"
                className="h-10 shrink-0 rounded-lg px-3.5 text-[13px] font-medium sm:h-9"
              >
                <Link
                  href={`/auth/sign-in?callbackUrl=${encodeURIComponent(`/u/${profile.username}`)}`}
                >
                  Sign in to connect
                </Link>
              </Button>
            ) : relationship ? (
              <>
                <RelationshipActions
                  targetUser={{
                    id: profile.id,
                    name: profile.name,
                    username: profile.username,
                  }}
                  relationship={relationship}
                  onRelationshipChange={handleProfileRelationshipChange}
                  compact
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={startingChat}
                  onClick={() => void handleMessageUser()}
                  data-testid="profile-message-button"
                  className="h-10 shrink-0 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium sm:h-9"
                >
                  <MessageCircle className="size-4" aria-hidden="true" />
                  <span>{startingChat ? 'Opening...' : 'Message'}</span>
                </Button>
              </>
            ) : null}
          </div>

          {/* Safe Public Social Counts — interactive triggers for Friends/Followers/Following */}
          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-border pt-4 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => handleOpenList('friends')}
              data-testid="profile-count-friends"
              className="min-h-11 rounded-lg bg-muted/50 px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="block text-xs text-muted-foreground">Friends</span>
              <span className="block text-lg font-semibold text-foreground">{counts.friends}</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenList('followers')}
              data-testid="profile-count-followers"
              className="min-h-11 rounded-lg bg-muted/50 px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="block text-xs text-muted-foreground">Followers</span>
              <span className="block text-lg font-semibold text-foreground">
                {counts.followers}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenList('following')}
              data-testid="profile-count-following"
              className="min-h-11 rounded-lg bg-muted/50 px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="block text-xs text-muted-foreground">Following</span>
              <span className="block text-lg font-semibold text-foreground">
                {counts.following}
              </span>
            </button>
            <div className="rounded-lg bg-muted/50 px-3 py-2">
              <span className="block text-xs text-muted-foreground">Public Posts</span>
              <span className="block text-lg font-semibold text-foreground">
                {counts.publicPosts}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      <Dialog
        open={activeList !== null}
        onOpenChange={(open) => {
          if (!open) {
            setActiveList(null);
          }
        }}
      >
        <DialogContent className="max-h-[82vh] overflow-hidden p-0">
          <DialogHeader className="border-b border-border px-5 py-4 pr-14">
            <DialogTitle>
              {activeList ? `${profile.name}'s ${LIST_LABELS[activeList].title}` : 'Connections'}
            </DialogTitle>
            <DialogDescription>@{profile.username}</DialogDescription>
          </DialogHeader>

          <div className="max-h-[60vh] space-y-2.5 overflow-y-auto px-5 py-4">
            {listLoading ? (
              <div className="space-y-3" aria-busy="true">
                <Skeleton className="h-16 w-full rounded-xl" />
                <Skeleton className="h-16 w-full rounded-xl" />
              </div>
            ) : listError ? (
              <p role="alert" className="text-sm text-destructive">
                {listError}
              </p>
            ) : listItems.length === 0 ? (
              <EmptyState
                icon={<Users className="size-6" />}
                title={activeList ? LIST_LABELS[activeList].title : 'Connections'}
                description={activeList ? LIST_LABELS[activeList].empty : ''}
              />
            ) : (
              <>
                {listItems.map((item) => (
                  <SocialUserRow
                    key={item.user.id}
                    user={item.user}
                    relationship={item.relationship}
                    onRelationshipChange={(next) =>
                      handleListItemRelationshipChange(item.user.id, next)
                    }
                    onNavigate={() => setActiveList(null)}
                  />
                ))}
                {listNextCursor && activeList ? (
                  <div className="pt-2 text-center">
                    <Button
                      type="button"
                      variant="secondary"
                      className="min-h-11"
                      disabled={listLoadingMore}
                      onClick={() => fetchSocialList(activeList, listNextCursor)}
                    >
                      {listLoadingMore ? 'Loading…' : 'Load more'}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
