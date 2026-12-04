'use client';

import Link from 'next/link';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { getUserInitials } from '@/lib/initials';
import { type SocialUserSummary, type ViewerRelationship } from '@/lib/social-relationships';
import { RelationshipActions } from './relationship-actions';

export interface SocialUserRowProps {
  user: SocialUserSummary;
  relationship?: ViewerRelationship;
  subtitle?: string;
  onRelationshipChange?: (next: ViewerRelationship, prev: ViewerRelationship) => void;
  onNavigate?: () => void;
}

export function SocialUserRow({
  user,
  relationship,
  subtitle,
  onRelationshipChange,
  onNavigate,
}: SocialUserRowProps) {
  const initials = getUserInitials(user.name, user.username);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5 sm:flex-row sm:items-center sm:justify-between">
      <Link
        href={`/u/${user.username}`}
        onClick={onNavigate}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Avatar
          className="size-12 shrink-0 border border-border"
          storyRing={user.storyRing ?? 'none'}
          data-testid={`social-user-avatar-${user.username}`}
        >
          {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
          <AvatarFallback>{initials}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{user.name}</p>
          <p className="truncate text-xs text-muted-foreground">@{user.username}</p>
          {subtitle ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</p>
          ) : user.bio ? (
            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">{user.bio}</p>
          ) : null}
        </div>
      </Link>

      {relationship && relationship.friendshipStatus !== 'SELF' ? (
        <RelationshipActions
          targetUser={{ id: user.id, name: user.name, username: user.username }}
          relationship={relationship}
          onRelationshipChange={onRelationshipChange}
          compact
        />
      ) : null}
    </div>
  );
}
