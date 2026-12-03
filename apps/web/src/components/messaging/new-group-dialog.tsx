'use client';

import * as React from 'react';
import { LIMITS } from '@repo/shared';
import { Check, Search, X } from 'lucide-react';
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

interface CandidateUser {
  id: string;
  name: string;
  username: string;
  image: string | null;
}

export interface NewGroupDialogProps {
  open: boolean;
  currentUserId: string;
  onOpenChange: (open: boolean) => void;
  onGroupCreated: (conversation: ConversationSummaryDto) => void;
}

export function NewGroupDialog({
  open,
  currentUserId,
  onOpenChange,
  onGroupCreated,
}: NewGroupDialogProps) {
  const [groupName, setGroupName] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<CandidateUser[]>([]);
  const [selectedUsers, setSelectedUsers] = React.useState<CandidateUser[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const maxAdditional = LIMITS.GROUP_CHAT_MAX_MEMBERS - 1;
  const totalMembers = selectedUsers.length + 1;

  React.useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const trimmed = query.trim();

    const timer = setTimeout(() => {
      void (async () => {
        setLoading(true);
        try {
          const url =
            trimmed.length > 0
              ? `/api/search?tab=users&q=${encodeURIComponent(trimmed)}&limit=15`
              : '/api/friends?limit=15';

          const response = await fetch(url, { credentials: 'same-origin' });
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
                user.id !== currentUserId &&
                !seen.has(user.id)
              ) {
                seen.add(user.id);
                parsed.push(user);
              }
            }
            setResults(parsed);
          }
        } catch {
          // ignore transient search failures
        } finally {
          if (!cancelled) {
            setLoading(false);
          }
        }
      })();
    }, trimmed.length > 0 ? 220 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, currentUserId]);

  function toggleMember(candidate: CandidateUser) {
    setError(null);
    setSelectedUsers((prev) => {
      const exists = prev.some((u) => u.id === candidate.id);
      if (exists) {
        return prev.filter((u) => u.id !== candidate.id);
      }
      if (prev.length >= maxAdditional) {
        setError(`Group chats can have at most ${LIMITS.GROUP_CHAT_MAX_MEMBERS} total members.`);
        return prev;
      }
      return [...prev, candidate];
    });
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedName = groupName.trim();
    if (!trimmedName) {
      setError('Group name is required.');
      return;
    }
    if (selectedUsers.length === 0) {
      setError('Select at least one member to create a group.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch('/api/conversations/group', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          memberIds: selectedUsers.map((u) => u.id),
        }),
      });

      const payload = (await response.json()) as {
        conversation?: ConversationSummaryDto;
        error?: { message?: string };
      };

      if (!response.ok || !payload.conversation) {
        setError(payload.error?.message ?? 'Could not create group chat.');
        return;
      }

      onGroupCreated(payload.conversation);
      setGroupName('');
      setQuery('');
      setSelectedUsers([]);
      onOpenChange(false);
    } catch {
      setError('Network error while creating group.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="new-group-dialog">
        <DialogHeader>
          <DialogTitle>New Group Chat</DialogTitle>
          <DialogDescription>
            Create a text-only group chat with up to {LIMITS.GROUP_CHAT_MAX_MEMBERS} members.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="new-group-name" className="text-xs font-medium text-foreground">
              Group name
            </label>
            <Input
              id="new-group-name"
              value={groupName}
              onChange={(event) => setGroupName(event.target.value)}
              maxLength={LIMITS.GROUP_CHAT_NAME_MAX_LENGTH}
              placeholder="e.g. Weekend Plans"
              data-testid="new-group-name-input"
              required
            />
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Members (including you)</span>
            <span data-testid="new-group-member-counter" className="font-medium text-foreground">
              {totalMembers} / {LIMITS.GROUP_CHAT_MAX_MEMBERS}
            </span>
          </div>

          {selectedUsers.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {selectedUsers.map((user) => (
                <span
                  key={user.id}
                  className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
                >
                  <span className="max-w-32 truncate">{user.name}</span>
                  <button
                    type="button"
                    onClick={() => toggleMember(user)}
                    aria-label={`Remove ${user.name}`}
                    className="rounded-full p-0.5 hover:bg-primary/20"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search people to add..."
              aria-label="Search users to add to group"
              data-testid="new-group-search-input"
              className="pl-9"
            />
          </div>

          <div className="max-h-52 overflow-y-auto rounded-lg border border-border p-1.5">
            {loading ? (
              <p className="p-3 text-center text-xs text-muted-foreground">Searching...</p>
            ) : results.length === 0 ? (
              <p className="p-3 text-center text-xs text-muted-foreground">
                No matching users found.
              </p>
            ) : (
              <ul className="space-y-1">
                {results.map((user) => {
                  const isSelected = selectedUsers.some((u) => u.id === user.id);
                  return (
                    <li key={user.id}>
                      <button
                        type="button"
                        onClick={() => toggleMember(user)}
                        data-testid={`new-group-candidate-${user.username}`}
                        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Avatar className="size-8">
                          {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                          <AvatarFallback className="text-xs">
                            {getUserInitials(user.name, user.username)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {user.name}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            @{user.username}
                          </span>
                        </span>
                        <span
                          aria-hidden="true"
                          className={`flex size-5 items-center justify-center rounded-full border ${
                            isSelected
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input'
                          }`}
                        >
                          {isSelected ? <Check className="size-3" /> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting || !groupName.trim() || selectedUsers.length === 0}
              data-testid="create-group-submit"
            >
              {submitting ? 'Creating...' : 'Create Group'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
