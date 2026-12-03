'use client';

import * as React from 'react';
import { LIMITS, type PresenceStatus } from '@repo/shared';
import { LogOut, Search, Shield, UserMinus, UserPlus } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getUserInitials } from '@/lib/initials';
import { type ConversationSummaryDto } from '@/lib/messaging-types';
import { cn } from '@/lib/utils';

interface CandidateUser {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface GroupInfoDialogProps {
  open: boolean;
  conversation: ConversationSummaryDto;
  currentUserId: string;
  presenceMap: Record<string, PresenceStatus>;
  onOpenChange: (open: boolean) => void;
  onConversationUpdated: (conversation: ConversationSummaryDto) => void;
  onLeftGroup: (conversationId: string) => void;
}

export function GroupInfoDialog({
  open,
  conversation,
  currentUserId,
  presenceMap,
  onOpenChange,
  onConversationUpdated,
  onLeftGroup,
}: GroupInfoDialogProps) {
  const isAdmin = conversation.myRole === 'ADMIN';
  const atCapacity = conversation.participantCount >= LIMITS.GROUP_CHAT_MAX_MEMBERS;

  const [renameState, setRenameState] = React.useState<{ baseId: string; value: string }>(() => ({
    baseId: conversation.id,
    value: conversation.name ?? '',
  }));
  const renameValue =
    renameState.baseId === conversation.id ? renameState.value : (conversation.name ?? '');

  const [renaming, setRenaming] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [searchResults, setSearchResults] = React.useState<CandidateUser[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [addingUserId, setAddingUserId] = React.useState<string | null>(null);
  const [removingUserId, setRemovingUserId] = React.useState<string | null>(null);
  const [leaving, setLeaving] = React.useState(false);
  const [confirmLeave, setConfirmLeave] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [statusMessage, setStatusMessage] = React.useState<string | null>(null);

  const memberIdsSet = React.useMemo(
    () => new Set(conversation.participants.map((p) => p.userId)),
    [conversation.participants],
  );

  const adminCount = conversation.participants.filter((p) => p.role === 'ADMIN').length;
  const isSoleAdmin = isAdmin && adminCount === 1 && conversation.participantCount > 1;
  const isLastMember = conversation.participantCount <= 1;

  React.useEffect(() => {
    if (!open || !isAdmin) {
      return;
    }

    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        setSearching(true);
        try {
          const response = await fetch(
            `/api/search?tab=users&q=${encodeURIComponent(trimmed)}&limit=10`,
            { credentials: 'same-origin' },
          );
          if (!response.ok || cancelled) {
            return;
          }
          const data = (await response.json()) as { items?: Array<{ user?: CandidateUser }> };
          if (!cancelled) {
            const seen = new Set<string>();
            const parsed: CandidateUser[] = [];
            for (const item of data.items ?? []) {
              const user = item?.user;
              if (
                user &&
                user.id &&
                user.name &&
                user.username &&
                !memberIdsSet.has(user.id) &&
                !seen.has(user.id)
              ) {
                seen.add(user.id);
                parsed.push(user);
              }
            }
            setSearchResults(parsed);
          }
        } catch {
          // ignore transient search errors
        } finally {
          if (!cancelled) {
            setSearching(false);
          }
        }
      })();
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, isAdmin, searchQuery, memberIdsSet]);

  async function handleRename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed || renaming) {
      return;
    }

    setRenaming(true);
    setError(null);
    setStatusMessage(null);
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });

      const payload = (await response.json()) as {
        conversation?: ConversationSummaryDto;
        error?: { message?: string };
      };

      if (!response.ok || !payload.conversation) {
        setError(payload.error?.message ?? 'Could not rename group.');
        return;
      }

      onConversationUpdated(payload.conversation);
      setStatusMessage('Group name updated.');
    } catch {
      setError('Network error while renaming group.');
    } finally {
      setRenaming(false);
    }
  }

  async function handleAddMember(userId: string) {
    if (addingUserId || atCapacity) {
      return;
    }
    setAddingUserId(userId);
    setError(null);
    setStatusMessage(null);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversation.id)}/members`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberIds: [userId] }),
        },
      );

      const payload = (await response.json()) as {
        conversation?: ConversationSummaryDto;
        error?: { message?: string };
      };

      if (!response.ok || !payload.conversation) {
        setError(payload.error?.message ?? 'Could not add member.');
        return;
      }

      onConversationUpdated(payload.conversation);
      setSearchResults((prev) => prev.filter((u) => u.id !== userId));
      setStatusMessage('Member added to group.');
    } catch {
      setError('Network error while adding member.');
    } finally {
      setAddingUserId(null);
    }
  }

  async function handleRemoveMember(targetUserId: string) {
    if (removingUserId) {
      return;
    }
    setRemovingUserId(targetUserId);
    setError(null);
    setStatusMessage(null);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversation.id)}/members/${encodeURIComponent(targetUserId)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
        },
      );

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setError(payload.error?.message ?? 'Could not remove member.');
        return;
      }

      const updatedParticipants = conversation.participants.filter(
        (p) => p.userId !== targetUserId,
      );
      onConversationUpdated({
        ...conversation,
        participants: updatedParticipants,
        participantCount: updatedParticipants.length,
      });
      setStatusMessage('Member removed from group.');
    } catch {
      setError('Network error while removing member.');
    } finally {
      setRemovingUserId(null);
    }
  }

  async function handleLeaveGroup() {
    if (leaving) {
      return;
    }
    setLeaving(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversation.id)}/leave`,
        {
          method: 'POST',
          credentials: 'same-origin',
        },
      );

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setError(payload.error?.message ?? 'Could not leave group.');
        return;
      }

      setConfirmLeave(false);
      onOpenChange(false);
      onLeftGroup(conversation.id);
    } catch {
      setError('Network error while leaving group.');
    } finally {
      setLeaving(false);
    }
  }

  const visibleSearchResults = searchQuery.trim() ? searchResults : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto" data-testid="group-info-dialog">
        <DialogHeader>
          <DialogTitle>{conversation.displayName}</DialogTitle>
          <DialogDescription>
            Group info &middot; {conversation.participantCount} / {LIMITS.GROUP_CHAT_MAX_MEMBERS}{' '}
            members
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {error ? (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}

          {statusMessage ? (
            <p role="status" className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-primary">
              {statusMessage}
            </p>
          ) : null}

          {isAdmin ? (
            <form onSubmit={handleRename} className="space-y-2">
              <label htmlFor="rename-group-input" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Rename Group
              </label>
              <div className="flex gap-2">
                <Input
                  id="rename-group-input"
                  value={renameValue}
                  onChange={(event) =>
                    setRenameState({ baseId: conversation.id, value: event.target.value })
                  }
                  maxLength={LIMITS.GROUP_CHAT_NAME_MAX_LENGTH}
                  data-testid="rename-group-input"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={renaming || !renameValue.trim()}
                  data-testid="rename-group-submit"
                  className="min-h-10 shrink-0"
                >
                  {renaming ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </form>
          ) : null}

          {isAdmin ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Add Members {atCapacity ? '(Group Full)' : ''}
              </p>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  disabled={atCapacity}
                  placeholder={atCapacity ? 'Maximum 50 members reached' : 'Search users to add...'}
                  aria-label="Search users to add to group"
                  data-testid="group-add-member-search"
                  className="pl-9"
                />
              </div>

              {searching ? (
                <p className="text-xs text-muted-foreground">Searching...</p>
              ) : visibleSearchResults.length > 0 ? (
                <ul className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
                  {visibleSearchResults.map((candidate) => (
                    <li
                      key={candidate.id}
                      className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Avatar className="size-7">
                          {candidate.image ? (
                            <AvatarImage src={candidate.image} alt={candidate.name} />
                          ) : null}
                          <AvatarFallback className="text-[11px]">
                            {getUserInitials(candidate.name, candidate.username)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-foreground">
                            {candidate.name}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            @{candidate.username}
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={Boolean(addingUserId) || atCapacity}
                        onClick={() => void handleAddMember(candidate.id)}
                        data-testid={`group-add-member-${candidate.username}`}
                        className="h-8 gap-1 text-xs"
                      >
                        <UserPlus className="size-3.5" aria-hidden="true" />
                        <span>{addingUserId === candidate.id ? 'Adding...' : 'Add'}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Members ({conversation.participantCount})
            </p>
            <ul className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-1.5">
              {conversation.participants.map((member) => {
                const online = presenceMap[member.userId] === 'online';
                const isSelf = member.userId === currentUserId;

                return (
                  <li
                    key={member.userId}
                    data-testid={`group-member-row-${member.username}`}
                    className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="relative shrink-0">
                        <Avatar className="size-8">
                          {member.image ? (
                            <AvatarImage src={member.image} alt={member.name} />
                          ) : null}
                          <AvatarFallback className="text-xs">
                            {getUserInitials(member.name, member.username)}
                          </AvatarFallback>
                        </Avatar>
                        <span
                          aria-label={online ? 'Online' : 'Offline'}
                          className={cn(
                            'absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card',
                            online ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                          )}
                        />
                      </span>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {member.name}
                            {isSelf ? ' (You)' : ''}
                          </span>
                          {member.role === 'ADMIN' ? (
                            <span
                              data-testid={`group-admin-badge-${member.username}`}
                              className="inline-flex items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary"
                            >
                              <Shield className="size-2.5" aria-hidden="true" />
                              Admin
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">@{member.username}</p>
                      </div>
                    </div>

                    {isAdmin && !isSelf ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={Boolean(removingUserId)}
                        onClick={() => void handleRemoveMember(member.userId)}
                        data-testid={`group-remove-member-${member.username}`}
                        aria-label={`Remove ${member.name}`}
                        className="h-8 gap-1 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                      >
                        <UserMinus className="size-3.5" aria-hidden="true" />
                        <span>{removingUserId === member.userId ? 'Removing...' : 'Remove'}</span>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="border-t border-border pt-3">
            {!confirmLeave ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmLeave(true)}
                data-testid="leave-group-trigger"
                className="min-h-10 w-full gap-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <LogOut className="size-4" aria-hidden="true" />
                <span>Leave Group</span>
              </Button>
            ) : (
              <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                <p className="text-xs leading-relaxed text-foreground">
                  {isLastMember
                    ? 'You are the last member. Leaving will permanently delete this group and its message history.'
                    : isSoleAdmin
                      ? 'You are the sole admin. Leaving will automatically transfer admin rights to the oldest remaining member.'
                      : 'Are you sure you want to leave this group chat?'}
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setConfirmLeave(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={leaving}
                    onClick={() => void handleLeaveGroup()}
                    data-testid="leave-group-confirm"
                  >
                    {leaving ? 'Leaving...' : 'Confirm Leave'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
