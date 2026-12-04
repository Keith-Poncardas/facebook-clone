'use client';

import * as React from 'react';
import { type PresenceStatus, type StoryRingStatus } from '@repo/shared';
import { MessageCircle } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'nextjs-toploader/app';
import { useRealtime } from '@/components/realtime/realtime-provider';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getUserInitials } from '@/lib/initials';
import { cn } from '@/lib/utils';

export interface ContactPerson {
  id: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface ContactsWidgetProps {
  initialContacts?: ContactPerson[];
}

export function ContactsWidget({ initialContacts }: ContactsWidgetProps) {
  const router = useRouter();
  const { isConnected, queryPresence, subscribePresence, unsubscribePresence, onPresenceUpdate } =
    useRealtime();
  const [contacts, setContacts] = React.useState<ContactPerson[]>(() => initialContacts ?? []);
  const [loading, setLoading] = React.useState<boolean>(() => !initialContacts);
  const [openingId, setOpeningId] = React.useState<string | null>(null);
  const [presenceMap, setPresenceMap] = React.useState<Record<string, PresenceStatus>>({});

  React.useEffect(() => {
    if (initialContacts !== undefined) {
      return;
    }

    let cancelled = false;

    async function loadFriends() {
      try {
        const response = await fetch('/api/friends?limit=15', {
          credentials: 'same-origin',
        });
        if (!response.ok || cancelled) {
          return;
        }
        const data = (await response.json()) as {
          items?: Array<{ user?: ContactPerson }>;
        };
        if (cancelled) {
          return;
        }
        const parsed = (data.items ?? [])
          .map((item) => item.user)
          .filter((user): user is ContactPerson => Boolean(user?.id && user?.name && user?.username));
        setContacts(parsed);
      } catch {
        // Non-critical sidebar widget degrades silently on network errors
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadFriends();

    return () => {
      cancelled = true;
    };
  }, [initialContacts]);

  const contactIdsKey = React.useMemo(
    () => contacts.map((contact) => contact.id).join(','),
    [contacts],
  );

  React.useEffect(() => {
    const ids = contactIdsKey ? contactIdsKey.split(',') : [];
    if (ids.length === 0) {
      return;
    }

    let cancelled = false;
    subscribePresence(ids);

    void queryPresence(ids).then((statuses) => {
      if (!cancelled) {
        setPresenceMap((prev) => ({ ...prev, ...statuses }));
      }
    });

    const offPresence = onPresenceUpdate((event) => {
      if (ids.includes(event.userId)) {
        setPresenceMap((prev) => ({ ...prev, [event.userId]: event.status }));
      }
    });

    return () => {
      cancelled = true;
      offPresence();
      unsubscribePresence(ids);
    };
  }, [
    contactIdsKey,
    isConnected,
    onPresenceUpdate,
    queryPresence,
    subscribePresence,
    unsubscribePresence,
  ]);

  const sortedContacts = React.useMemo(() => {
    return [...contacts].sort((a, b) => {
      const aOnline = presenceMap[a.id] === 'online' ? 1 : 0;
      const bOnline = presenceMap[b.id] === 'online' ? 1 : 0;
      return bOnline - aOnline;
    });
  }, [contacts, presenceMap]);

  async function handleStartDirectChat(contactId: string) {
    if (openingId) {
      return;
    }
    setOpeningId(contactId);
    try {
      const response = await fetch('/api/conversations/direct', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ recipientId: contactId }),
      });

      if (!response.ok) {
        router.push('/messages');
        return;
      }

      const data = (await response.json()) as { conversation?: { id?: string } };
      if (data.conversation?.id) {
        router.push(`/messages?c=${encodeURIComponent(data.conversation.id)}`);
      } else {
        router.push('/messages');
      }
    } catch {
      router.push('/messages');
    } finally {
      setOpeningId(null);
    }
  }

  const onlineCount = sortedContacts.filter((c) => presenceMap[c.id] === 'online').length;

  return (
    <Card data-testid="contacts-widget">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle as="h2" className="text-sm font-semibold">Contacts</CardTitle>
        <Link
          href="/messages"
          className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {onlineCount > 0 ? `${onlineCount} online` : 'Messages'}
        </Link>
      </CardHeader>
      <CardContent className="space-y-1">
        {loading ? (
          <div className="space-y-2.5" aria-label="Loading contacts">
            <Skeleton className="h-9 w-full rounded-lg" />
            <Skeleton className="h-9 w-full rounded-lg" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ) : sortedContacts.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Add friends to see who&apos;s online and start a quick chat.
          </p>
        ) : (
          <ul className="space-y-1">
            {sortedContacts.slice(0, 10).map((contact) => {
              const online = presenceMap[contact.id] === 'online';
              const isOpening = openingId === contact.id;
              return (
                <li key={contact.id}>
                  <button
                    type="button"
                    disabled={Boolean(openingId)}
                    onClick={() => void handleStartDirectChat(contact.id)}
                    data-testid={`contact-row-${contact.username}`}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                  >
                    <span className="relative shrink-0">
                      <Avatar
                        className="size-8"
                        storyRing={contact.storyRing ?? 'none'}
                        data-testid={`contact-avatar-${contact.username}`}
                      >
                        {contact.image ? (
                          <AvatarImage src={contact.image} alt={contact.name} />
                        ) : null}
                        <AvatarFallback className="text-xs">
                          {getUserInitials(contact.name, contact.username)}
                        </AvatarFallback>
                      </Avatar>
                      <span
                        data-testid={`contact-presence-${contact.username}`}
                        data-status={online ? 'online' : 'offline'}
                        aria-label={online ? 'Online' : 'Offline'}
                        className={cn(
                          'absolute -bottom-0.5 -right-0.5 z-10 size-2.5 rounded-full ring-2 ring-card',
                          online ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                        )}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {contact.name}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {isOpening ? 'Opening chat...' : online ? 'Active now' : `@${contact.username}`}
                      </span>
                    </span>
                    <MessageCircle
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
