'use client';

import * as React from 'react';
import { MessageCircle, Search } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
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

export interface NewDirectDialogProps {
  open: boolean;
  currentUserId: string;
  onOpenChange: (open: boolean) => void;
  onConversationReady: (conversation: ConversationSummaryDto) => void;
}

export function NewDirectDialog({
  open,
  currentUserId,
  onOpenChange,
  onConversationReady,
}: NewDirectDialogProps) {
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<CandidateUser[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [submittingId, setSubmittingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;
    const trimmed = query.trim();

    const timer = setTimeout(() => {
      void (async () => {
        setLoading(true);
        setError(null);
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
          if (!cancelled) {
            setError('Unable to load users right now.');
          }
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

  async function handleSelectUser(recipientId: string) {
    if (submittingId) {
      return;
    }
    setSubmittingId(recipientId);
    setError(null);
    try {
      const response = await fetch('/api/conversations/direct', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientId }),
      });

      const payload = (await response.json()) as {
        conversation?: ConversationSummaryDto;
        error?: { message?: string };
      };

      if (!response.ok || !payload.conversation) {
        setError(payload.error?.message ?? 'Could not start conversation.');
        return;
      }

      onConversationReady(payload.conversation);
      setQuery('');
      onOpenChange(false);
    } catch {
      setError('Network error while starting conversation.');
    } finally {
      setSubmittingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="new-direct-dialog">
        <DialogHeader>
          <DialogTitle>New Direct Message</DialogTitle>
          <DialogDescription>
            Search for a person by name or @username, or choose from your friends.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search people..."
              aria-label="Search users to message"
              data-testid="new-direct-search-input"
              className="pl-9"
            />
          </div>

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <div className="max-h-72 overflow-y-auto rounded-lg border border-border p-1.5">
            {loading ? (
              <p className="p-3 text-center text-xs text-muted-foreground">Searching...</p>
            ) : results.length === 0 ? (
              <p className="p-3 text-center text-xs text-muted-foreground">
                {query.trim()
                  ? 'No matching users found.'
                  : 'No friends yet. Type a name or username above to search all users.'}
              </p>
            ) : (
              <ul className="space-y-1">
                {results.map((user) => (
                  <li key={user.id}>
                    <button
                      type="button"
                      disabled={Boolean(submittingId)}
                      onClick={() => void handleSelectUser(user.id)}
                      data-testid={`new-direct-user-${user.username}`}
                      className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                    >
                      <Avatar className="size-9">
                        {user.image ? <AvatarImage src={user.image} alt={user.name} /> : null}
                        <AvatarFallback>{getUserInitials(user.name, user.username)}</AvatarFallback>
                      </Avatar>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">
                          {user.name}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          @{user.username}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground">
                        <MessageCircle className="size-4" aria-hidden="true" />
                        <span>{submittingId === user.id ? 'Opening...' : 'Chat'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
