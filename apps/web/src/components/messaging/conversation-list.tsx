'use client';

import * as React from 'react';
import { type PresenceStatus } from '@repo/shared';
import { MessageSquarePlus, Search, Users } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { getUserInitials } from '@/lib/initials';
import { type ConversationSummaryDto } from '@/lib/messaging-types';
import { cn } from '@/lib/utils';

export interface ConversationListProps {
  conversations: ConversationSummaryDto[];
  activeConversationId: string | null;
  currentUserId: string;
  presenceMap: Record<string, PresenceStatus>;
  nextCursor: string | null;
  loadingMore: boolean;
  onSelectConversation: (conversationId: string) => void;
  onLoadMore: () => void;
  onOpenNewDirect: () => void;
  onOpenNewGroup: () => void;
}

function formatCompactTime(iso: string | null): string {
  if (!iso) {
    return '';
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  const now = Date.now();
  const diffMs = Math.max(0, now - parsed.getTime());
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) {
    return 'now';
  }
  if (diffMin < 60) {
    return `${diffMin}m`;
  }
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) {
    return `${diffHrs}h`;
  }
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays < 7) {
    return `${diffDays}d`;
  }
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(parsed);
}

export function ConversationList({
  conversations,
  activeConversationId,
  currentUserId,
  presenceMap,
  nextCursor,
  loadingMore,
  onSelectConversation,
  onLoadMore,
  onOpenNewDirect,
  onOpenNewGroup,
}: ConversationListProps) {
  return (
    <section
      aria-label="Conversations"
      data-testid="conversation-list-pane"
      className="flex h-full min-h-0 flex-col bg-card"
    >
      {/* Borderless Messenger-style header + search trigger pill */}
      <header className="shrink-0">
        <div className="flex h-14 items-center justify-between gap-2 px-4 pt-1">
          <h1 className="text-xl font-bold tracking-tight text-foreground">Messages</h1>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onOpenNewDirect}
              aria-label="New chat"
              title="New chat"
              data-testid="new-direct-button"
              className="size-9 rounded-full bg-secondary/80 text-foreground hover:bg-secondary"
            >
              <MessageSquarePlus className="size-[18px]" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onOpenNewGroup}
              aria-label="New group"
              title="New group"
              data-testid="new-group-button"
              className="size-9 rounded-full bg-secondary/80 text-foreground hover:bg-secondary"
            >
              <Users className="size-[18px]" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div className="px-4 pb-2.5 pt-0.5">
          <button
            type="button"
            onClick={onOpenNewDirect}
            data-testid="inbox-search-trigger"
            aria-label="Search people to message"
            className="flex h-9 w-full items-center gap-2.5 rounded-full bg-secondary/80 px-3.5 text-left text-sm text-muted-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">Search people to message</span>
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-2">
        {conversations.length === 0 ? (
          <EmptyState
            icon={<MessageSquarePlus className="size-5" aria-hidden="true" />}
            title="No conversations yet"
            description="Start a 1-on-1 direct message or create a group chat with up to 50 members."
            className="border-0 bg-transparent px-4 py-10 shadow-none"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={onOpenNewDirect}>
                  New Chat
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={onOpenNewGroup}>
                  New Group
                </Button>
              </div>
            }
          />
        ) : (
          <ul className="space-y-0.5">
            {conversations.map((conv) => {
              const isSelected = conv.id === activeConversationId;
              const isDirect = conv.type === 'DIRECT';
              const directOther = conv.otherUser;
              const directOnline =
                isDirect && directOther ? presenceMap[directOther.id] === 'online' : false;

              const previewPrefix =
                conv.lastMessage && conv.lastMessage.senderId === currentUserId
                  ? 'You: '
                  : conv.type === 'GROUP' && conv.lastMessage
                    ? `${conv.lastMessage.senderDisplayName}: `
                    : '';

              const previewText = conv.lastMessage
                ? conv.lastMessage.hasStorySnapshot
                  ? conv.lastMessage.senderId === currentUserId
                    ? `You replied to a story: ${conv.lastMessage.body}`
                    : conv.type === 'GROUP'
                      ? `${conv.lastMessage.senderDisplayName} replied to a story: ${conv.lastMessage.body}`
                      : `Replied to your story: ${conv.lastMessage.body}`
                  : `${previewPrefix}${conv.lastMessage.body}`
                : isDirect
                  ? 'Start chatting...'
                  : `${conv.participantCount} members`;

              const timestamp = formatCompactTime(conv.lastMessageAt ?? conv.createdAt);

              return (
                <li key={conv.id}>
                  <button
                    type="button"
                    onClick={() => onSelectConversation(conv.id)}
                    data-testid={`conversation-item-${conv.id}`}
                    aria-current={isSelected ? 'true' : undefined}
                    className={cn(
                      'flex min-h-[64px] w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isSelected ? 'bg-primary/10 text-foreground' : 'hover:bg-accent/70',
                    )}
                  >
                    <span className="relative shrink-0">
                      {isDirect ? (
                        <Avatar
                          className="size-12"
                          storyRing={directOther?.storyRing ?? 'none'}
                          data-testid={`conversation-avatar-${conv.id}`}
                        >
                          {directOther?.image ? (
                            <AvatarImage src={directOther.image} alt={conv.displayName} />
                          ) : null}
                          <AvatarFallback>
                            {getUserInitials(conv.displayName, directOther?.username ?? 'DU')}
                          </AvatarFallback>
                        </Avatar>
                      ) : (
                        <span className="flex size-12 items-center justify-center rounded-full bg-primary/15 text-primary">
                          <Users className="size-5" aria-hidden="true" />
                        </span>
                      )}

                      {isDirect && directOther ? (
                        <span
                          data-testid={`conversation-presence-${conv.id}`}
                          data-status={directOnline ? 'online' : 'offline'}
                          aria-label={directOnline ? 'Online' : 'Offline'}
                          className={cn(
                            'absolute bottom-0 right-0 z-10 size-3 rounded-full ring-2 ring-card',
                            directOnline ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                          )}
                        />
                      ) : null}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          className={cn(
                            'truncate text-[15px] leading-snug',
                            conv.unreadCount > 0
                              ? 'font-bold text-foreground'
                              : 'font-medium text-foreground',
                          )}
                        >
                          {conv.displayName}
                        </span>
                        {timestamp ? (
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {timestamp}
                          </span>
                        ) : null}
                      </span>

                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span
                          className={cn(
                            'truncate text-[13px] leading-snug',
                            conv.unreadCount > 0
                              ? 'font-semibold text-foreground'
                              : 'text-muted-foreground',
                          )}
                        >
                          {previewText}
                        </span>
                        {conv.unreadCount > 0 ? (
                          <span
                            data-testid={`conversation-unread-${conv.id}`}
                            className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
                          >
                            {conv.unreadCount > 99 ? '99+' : conv.unreadCount}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor ? (
          <div className="mt-2 px-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loadingMore}
              onClick={onLoadMore}
              className="min-h-10 w-full"
            >
              {loadingMore ? 'Loading...' : 'Load older conversations'}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
