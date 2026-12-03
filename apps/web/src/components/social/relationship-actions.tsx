'use client';

import { useState } from 'react';
import { Check, Clock, Rss, UserCheck, UserMinus, UserPlus, X } from 'lucide-react';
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { type ViewerRelationship } from '@/lib/social-relationships';
import { cn } from '@/lib/utils';

export interface RelationshipActionsProps {
  targetUser: {
    id: string;
    name: string;
    username: string;
  };
  relationship: ViewerRelationship;
  onRelationshipChange?: (next: ViewerRelationship, prev: ViewerRelationship) => void;
  compact?: boolean;
  density?: 'default' | 'sidebar';
  testIdPrefix?: string;
  className?: string;
}

interface ApiErrorPayload {
  error?: {
    message?: string;
  };
}

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as ApiErrorPayload;
    if (data?.error?.message) {
      return data.error.message;
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return fallback;
}

/**
 * Renders strictly independent Friendship and Following controls for a target user.
 * Friendship mutations never alter `isFollowing`, and follow mutations never alter
 * `friendshipStatus`.
 */
export function RelationshipActions({
  targetUser,
  relationship,
  onRelationshipChange,
  compact = false,
  density = 'default',
  testIdPrefix = '',
  className,
}: RelationshipActionsProps) {
  const [friendBusy, setFriendBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [unfriendDialogOpen, setUnfriendDialogOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (relationship.friendshipStatus === 'SELF') {
    return null;
  }

  async function runFriendRequest(
    url: string,
    method: 'POST' | 'DELETE',
    body?: Record<string, unknown>,
  ) {
    setErrorMessage(null);
    setFriendBusy(true);
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const msg = await parseErrorMessage(response, 'Unable to update friendship.');
        setErrorMessage(msg);
        return;
      }

      const data = (await response.json()) as { relationship?: ViewerRelationship };
      if (data.relationship) {
        onRelationshipChange?.(data.relationship, relationship);
      }
      setUnfriendDialogOpen(false);
    } catch {
      setErrorMessage('Network error while updating friendship. Please try again.');
    } finally {
      setFriendBusy(false);
    }
  }

  async function handleToggleFollow() {
    setErrorMessage(null);
    setFollowBusy(true);
    try {
      const isCurrentlyFollowing = relationship.isFollowing;
      const response = await fetch(
        isCurrentlyFollowing
          ? `/api/follows/${encodeURIComponent(targetUser.id)}`
          : '/api/follows',
        {
          method: isCurrentlyFollowing ? 'DELETE' : 'POST',
          headers: isCurrentlyFollowing ? undefined : { 'Content-Type': 'application/json' },
          body: isCurrentlyFollowing
            ? undefined
            : JSON.stringify({ targetUserId: targetUser.id }),
        },
      );

      if (!response.ok) {
        const msg = await parseErrorMessage(response, 'Unable to update follow status.');
        setErrorMessage(msg);
        return;
      }

      const data = (await response.json()) as { relationship?: ViewerRelationship };
      if (data.relationship) {
        onRelationshipChange?.(data.relationship, relationship);
      }
    } catch {
      setErrorMessage('Network error while updating follow status. Please try again.');
    } finally {
      setFollowBusy(false);
    }
  }

  const isSidebar = density === 'sidebar';
  const buttonSize = compact || isSidebar ? 'sm' : 'default';
  const iconClass = isSidebar ? 'size-3.5' : 'size-4';
  const baseBtnClass = isSidebar
    ? 'h-7 shrink-0 gap-1 rounded-md px-2.5 text-xs font-medium shadow-none'
    : 'h-10 sm:h-9 shrink-0 gap-1.5 rounded-lg px-3.5 text-[13px] font-medium';
  const primarySidebarClass = isSidebar
    ? 'border-0 bg-primary/12 text-primary hover:bg-primary/20'
    : '';
  const subtleSidebarClass = isSidebar
    ? 'border-0 bg-secondary/75 text-foreground/85 hover:bg-secondary'
    : '';

  return (
    <div className={cn('flex flex-col', isSidebar ? 'gap-1' : 'gap-2', className)}>
      <div className={cn('flex flex-wrap items-center', isSidebar ? 'gap-1.5' : 'gap-2')}>
        {/* Independent Friendship Control */}
        {relationship.friendshipStatus === 'NONE' ? (
          <Button
            type="button"
            variant={isSidebar ? 'ghost' : 'default'}
            size={buttonSize}
            className={cn(baseBtnClass, primarySidebarClass)}
            disabled={friendBusy}
            onClick={() =>
              runFriendRequest('/api/friends/requests', 'POST', {
                targetUserId: targetUser.id,
              })
            }
            data-testid={`${testIdPrefix}add-friend-${targetUser.username}`}
          >
            <UserPlus className={iconClass} aria-hidden="true" />
            <span>{friendBusy ? 'Sending…' : 'Add Friend'}</span>
          </Button>
        ) : null}

        {relationship.friendshipStatus === 'PENDING_OUTGOING' ? (
          <Button
            type="button"
            variant={isSidebar ? 'ghost' : 'secondary'}
            size={buttonSize}
            className={cn(baseBtnClass, subtleSidebarClass)}
            disabled={friendBusy}
            onClick={() =>
              runFriendRequest(
                `/api/friends/requests/${encodeURIComponent(targetUser.id)}`,
                'DELETE',
              )
            }
            data-testid={`${testIdPrefix}cancel-request-${targetUser.username}`}
          >
            <Clock className={iconClass} aria-hidden="true" />
            <span>{friendBusy ? 'Canceling…' : isSidebar ? 'Requested' : 'Cancel Request'}</span>
          </Button>
        ) : null}

        {relationship.friendshipStatus === 'PENDING_INCOMING' ? (
          <div className={cn('flex flex-wrap items-center', isSidebar ? 'gap-1.5' : 'gap-2')}>
            <Button
              type="button"
              variant={isSidebar ? 'ghost' : 'default'}
              size={buttonSize}
              className={cn(baseBtnClass, primarySidebarClass)}
              disabled={friendBusy}
              onClick={() =>
                runFriendRequest(
                  `/api/friends/requests/${encodeURIComponent(targetUser.id)}/accept`,
                  'POST',
                )
              }
              data-testid={`${testIdPrefix}accept-request-${targetUser.username}`}
            >
              <Check className={iconClass} aria-hidden="true" />
              <span>{friendBusy ? 'Accepting…' : 'Accept'}</span>
            </Button>
            <Button
              type="button"
              variant={isSidebar ? 'ghost' : 'secondary'}
              size={buttonSize}
              className={cn(baseBtnClass, subtleSidebarClass)}
              disabled={friendBusy}
              onClick={() =>
                runFriendRequest(
                  `/api/friends/requests/${encodeURIComponent(targetUser.id)}/reject`,
                  'POST',
                )
              }
              data-testid={`${testIdPrefix}reject-request-${targetUser.username}`}
            >
              <X className={iconClass} aria-hidden="true" />
              <span>Reject</span>
            </Button>
          </div>
        ) : null}

        {relationship.friendshipStatus === 'FRIENDS' ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={isSidebar ? 'ghost' : 'secondary'}
                size={buttonSize}
                className={cn(baseBtnClass, subtleSidebarClass)}
                disabled={friendBusy}
                data-testid={`${testIdPrefix}friends-menu-${targetUser.username}`}
              >
                <UserCheck className={iconClass} aria-hidden="true" />
                <span>Friends</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                className="min-h-11 text-destructive focus:text-destructive"
                onSelect={() => setUnfriendDialogOpen(true)}
                data-testid={`${testIdPrefix}unfriend-trigger-${targetUser.username}`}
              >
                <UserMinus className="size-4" aria-hidden="true" />
                <span>Unfriend</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {/* Strictly Independent Following Control */}
        <Button
          type="button"
          variant={isSidebar ? 'ghost' : relationship.isFollowing ? 'secondary' : 'outline'}
          size={buttonSize}
          className={cn(
            baseBtnClass,
            isSidebar &&
              (relationship.isFollowing
                ? 'border-0 bg-secondary text-muted-foreground hover:bg-secondary/80'
                : subtleSidebarClass),
          )}
          disabled={followBusy}
          aria-pressed={relationship.isFollowing}
          onClick={handleToggleFollow}
          data-testid={`${testIdPrefix}follow-toggle-${targetUser.username}`}
        >
          <Rss className={iconClass} aria-hidden="true" />
          <span>
            {followBusy
              ? relationship.isFollowing
                ? 'Unfollowing…'
                : 'Following…'
              : relationship.isFollowing
                ? 'Following'
                : 'Follow'}
          </span>
        </Button>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <Dialog open={unfriendDialogOpen} onOpenChange={setUnfriendDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Unfriend {targetUser.name}?</DialogTitle>
            <DialogDescription>
              You and @{targetUser.username} will no longer be friends or see each other&apos;s
              friends-only posts. Your separate Following status will remain unchanged.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              className="min-h-11"
              disabled={friendBusy}
              onClick={() => setUnfriendDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={friendBusy}
              onClick={() =>
                runFriendRequest(`/api/friends/${encodeURIComponent(targetUser.id)}`, 'DELETE')
              }
              data-testid={`${testIdPrefix}confirm-unfriend-${targetUser.username}`}
            >
              {friendBusy ? 'Removing…' : 'Unfriend'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
