'use client';

import * as React from 'react';
import { LIMITS, type PresenceStatus } from '@repo/shared';
import { AlertCircle, ArrowLeft, Info, Send, Users } from 'lucide-react';
import Link from 'next/link';
import { StoryAvatar } from '@/components/stories/story-avatar';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { getUserInitials } from '@/lib/initials';
import {
  type ConversationParticipantDto,
  type ConversationSummaryDto,
  DELETED_USER_DISPLAY_NAME,
  type MessageDto,
  type MessageStorySnapshotDto,
} from '@/lib/messaging-types';
import { cn } from '@/lib/utils';
import { StorySnapshotCard } from './story-snapshot-card';

export interface TypingParticipant {
  userId: string;
  name: string;
  username: string;
  image: string | null;
}

export interface ChatThreadProps {
  conversation: ConversationSummaryDto;
  currentUserId: string;
  messages: MessageDto[];
  loadingMessages: boolean;
  loadingOlder: boolean;
  hasOlderMessages: boolean;
  presenceMap: Record<string, PresenceStatus>;
  typingParticipants: TypingParticipant[];
  evictedNotice: string | null;
  sending: boolean;
  sendError: string | null;
  onBackMobile: () => void;
  onOpenGroupInfo: () => void;
  onLoadOlder: () => void;
  onSendMessage: (body: string) => Promise<boolean>;
  onTypingActivity: () => void;
  onTypingStopped: () => void;
}

const MAX_SEEN_AVATARS = 5;
const MESSAGE_GROUP_WINDOW_MS = 2 * 60 * 1000;

const UNAVAILABLE_STORY_SNAPSHOT: MessageStorySnapshotDto = {
  status: 'unavailable',
  storyId: null,
  authorId: null,
  authorName: null,
  authorUsername: null,
  type: null,
  imageUrl: null,
  textContent: null,
  backgroundStyle: null,
  expiresAt: null,
};

function hasStorySnapshotPreview(msg: MessageDto | null): boolean {
  return Boolean(msg && (msg.hasStorySnapshot || msg.storySnapshot));
}

function isSameSenderBurst(a: MessageDto | null, b: MessageDto | null): boolean {
  if (!a || !b || a.senderId === null || b.senderId === null) {
    return false;
  }
  if (hasStorySnapshotPreview(a) || hasStorySnapshotPreview(b)) {
    return false;
  }
  if (a.senderId !== b.senderId) {
    return false;
  }
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (!Number.isFinite(timeA) || !Number.isFinite(timeB)) {
    return false;
  }
  return Math.abs(timeB - timeA) <= MESSAGE_GROUP_WINDOW_MS;
}

function formatMessageTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

/**
 * Maps each message ID to the non-self participants whose `lastReadAt` watermark
 * reaches that message as their latest viewed message (Facebook Messenger style).
 */
function computeSeenAvatarsByMessage(
  messages: readonly MessageDto[],
  participants: readonly ConversationParticipantDto[],
  currentUserId: string,
): Map<string, ConversationParticipantDto[]> {
  const seenMap = new Map<string, ConversationParticipantDto[]>();
  if (messages.length === 0) {
    return seenMap;
  }

  const parsedTimestamps = messages.map((msg) => Date.parse(msg.createdAt));

  for (const participant of participants) {
    if (participant.userId === currentUserId) {
      continue;
    }
    const readAtMs = Date.parse(participant.lastReadAt);
    if (!Number.isFinite(readAtMs)) {
      continue;
    }

    let latestReadIndex = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msgTime = parsedTimestamps[i]!;
      if (Number.isFinite(msgTime) && msgTime <= readAtMs) {
        latestReadIndex = i;
        break;
      }
    }

    if (latestReadIndex === -1) {
      continue;
    }

    const latestReadMsg = messages[latestReadIndex]!;
    // Never display a participant's seen avatar under their own message
    if (latestReadMsg.senderId === participant.userId) {
      continue;
    }

    const list = seenMap.get(latestReadMsg.id) ?? [];
    list.push(participant);
    seenMap.set(latestReadMsg.id, list);
  }

  return seenMap;
}

export function ChatThread({
  conversation,
  currentUserId,
  messages,
  loadingMessages,
  loadingOlder,
  hasOlderMessages,
  presenceMap,
  typingParticipants,
  evictedNotice,
  sending,
  sendError,
  onBackMobile,
  onOpenGroupInfo,
  onLoadOlder,
  onSendMessage,
  onTypingActivity,
  onTypingStopped,
}: ChatThreadProps) {
  const [draft, setDraft] = React.useState('');
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const messageListRef = React.useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = React.useRef(true);
  const hasInitialScrolledRef = React.useRef(false);
  const lastMessageIdRef = React.useRef<string | null>(null);

  const isDirect = conversation.type === 'DIRECT';
  const directOther = conversation.otherUser;
  const directOnline = isDirect && directOther ? presenceMap[directOther.id] === 'online' : false;
  const composerDisabled = Boolean(evictedNotice) || !conversation.canSend;

  const latestMessage = messages.length > 0 ? messages[messages.length - 1]! : null;
  const latestMessageId = latestMessage?.id ?? null;
  const latestMessageIsOwn = latestMessage?.senderId === currentUserId;
  const isAnyoneTyping = typingParticipants.length > 0 && !evictedNotice;

  const seenByMessageId = React.useMemo(
    () => computeSeenAvatarsByMessage(messages, conversation.participants, currentUserId),
    [messages, conversation.participants, currentUserId],
  );

  const scrollMessageListToBottom = React.useCallback((behavior: ScrollBehavior) => {
    const el = messageListRef.current;
    if (!el) {
      return;
    }
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const handleMessageListScroll = React.useCallback(() => {
    const el = messageListRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom <= 140;
  }, []);

  React.useEffect(() => {
    if (!latestMessageId || latestMessageId === lastMessageIdRef.current) {
      return;
    }
    lastMessageIdRef.current = latestMessageId;

    if (!hasInitialScrolledRef.current) {
      hasInitialScrolledRef.current = true;
      isNearBottomRef.current = true;
      scrollMessageListToBottom('auto');
      return;
    }

    if (latestMessageIsOwn || isNearBottomRef.current) {
      scrollMessageListToBottom('smooth');
    }
  }, [latestMessageId, latestMessageIsOwn, scrollMessageListToBottom]);

  React.useEffect(() => {
    if (isAnyoneTyping && isNearBottomRef.current) {
      scrollMessageListToBottom('smooth');
    }
  }, [isAnyoneTyping, scrollMessageListToBottom]);

  function resizeTextarea(el: HTMLTextAreaElement | null) {
    if (!el) {
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  async function submitDraft() {
    const trimmed = draft.trim();
    if (!trimmed || sending || composerDisabled) {
      return;
    }
    onTypingStopped();
    const ok = await onSendMessage(trimmed);
    if (ok) {
      setDraft('');
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
    }
  }

  function handleFormSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitDraft();
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitDraft();
    }
  }

  function handleDraftChange(event: React.ChangeEvent<HTMLTextAreaElement>) {
    const next = event.target.value;
    setDraft(next);
    resizeTextarea(event.target);
    if (next.trim().length > 0) {
      onTypingActivity();
    } else {
      onTypingStopped();
    }
  }

  const typingNames = typingParticipants.map((p) => p.name);
  const typingAccessibleLabel =
    typingNames.length === 1
      ? `${typingNames[0]} is typing`
      : typingNames.length === 2
        ? `${typingNames[0]} and ${typingNames[1]} are typing`
        : typingNames.length > 2
          ? 'Several people are typing'
          : null;

  const firstTyper = typingParticipants[0] ?? null;
  const charsLeft = LIMITS.MESSAGE_BODY_MAX_LENGTH - draft.length;

  return (
    <section
      aria-label={`Conversation with ${conversation.displayName}`}
      data-testid="chat-thread-pane"
      className="flex h-full min-h-0 flex-col bg-card"
    >
      {/* Fixed 64px header aligned pixel-for-pixel with ConversationList header */}
      <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onBackMobile}
            aria-label="Back to conversations"
            data-testid="mobile-back-to-inbox"
            className="size-10 shrink-0 rounded-full md:hidden"
          >
            <ArrowLeft className="size-5" aria-hidden="true" />
          </Button>

          <span className="relative shrink-0">
            {isDirect ? (
              directOther ? (
                <StoryAvatar
                  user={directOther}
                  storyRing={directOther.storyRing ?? 'none'}
                  interactive
                  avatarClassName="size-10"
                  testId="active-chat-avatar"
                />
              ) : (
                <Avatar className="size-10" data-testid="active-chat-avatar">
                  <AvatarFallback>
                    {getUserInitials(conversation.displayName, 'DU')}
                  </AvatarFallback>
                </Avatar>
              )
            ) : (
              <span className="flex size-10 items-center justify-center rounded-full bg-primary/15 text-primary">
                <Users className="size-5" aria-hidden="true" />
              </span>
            )}

            {isDirect && directOther ? (
              <span
                data-testid="active-chat-presence-dot"
                data-status={directOnline ? 'online' : 'offline'}
                aria-label={directOnline ? 'Online' : 'Offline'}
                className={cn(
                  'pointer-events-none absolute bottom-0 right-0 z-10 size-2.5 rounded-full ring-2 ring-card',
                  directOnline ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                )}
              />
            ) : null}
          </span>

          <div className="min-w-0">
            {isDirect && directOther ? (
              <Link
                href={`/u/${encodeURIComponent(directOther.username)}`}
                className="block truncate text-[15px] font-semibold leading-tight text-foreground hover:underline"
              >
                {conversation.displayName}
              </Link>
            ) : (
              <h2
                data-testid="active-chat-title"
                className="truncate text-[15px] font-semibold leading-tight text-foreground"
              >
                {conversation.displayName}
              </h2>
            )}
            <p className="mt-0.5 truncate text-xs leading-tight text-muted-foreground">
              {isDirect
                ? directOther
                  ? directOnline
                    ? 'Active now'
                    : `@${directOther.username}`
                  : DELETED_USER_DISPLAY_NAME
                : `${conversation.participantCount} members`}
            </p>
          </div>
        </div>

        {conversation.type === 'GROUP' && !evictedNotice ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onOpenGroupInfo}
            data-testid="open-group-info"
            aria-label="Group info and members"
            title="Group info and members"
            className="size-9 shrink-0 rounded-full text-primary hover:bg-primary/10"
          >
            <Info className="size-5" aria-hidden="true" />
          </Button>
        ) : null}
      </header>

      {/* Scrollable Message Stream */}
      <div
        ref={messageListRef}
        onScroll={handleMessageListScroll}
        data-testid="message-list"
        className="relative flex-1 overflow-y-auto overscroll-contain bg-background/40 px-3 py-4 sm:px-5"
      >
        {hasOlderMessages ? (
          <div className="flex justify-center pb-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingOlder}
              onClick={onLoadOlder}
              data-testid="load-older-messages"
              className="rounded-full"
            >
              {loadingOlder ? 'Loading older messages...' : 'Load older messages'}
            </Button>
          </div>
        ) : null}

        {loadingMessages ? (
          <div className="space-y-3" aria-label="Loading messages">
            <Skeleton className="h-12 w-2/3 rounded-2xl" />
            <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
            <Skeleton className="h-12 w-3/5 rounded-2xl" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full min-h-40 flex-col items-center justify-center text-center">
            <p className="text-sm font-semibold text-foreground">No messages yet</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Send a text message below to start the conversation.
            </p>
          </div>
        ) : (
          messages.map((msg, index) => {
            const isOwn = msg.senderId === currentUserId;
            const isDeletedSender = msg.senderId === null;
            const prevMsg = index > 0 ? messages[index - 1]! : null;
            const nextMsg = index < messages.length - 1 ? messages[index + 1]! : null;
            const groupedWithPrev = isSameSenderBurst(prevMsg, msg);
            const groupedWithNext = isSameSenderBurst(msg, nextMsg);
            const showSenderName =
              !isOwn &&
              (isDeletedSender || (conversation.type === 'GROUP' && !groupedWithPrev));
            const showAvatar = !isOwn && !groupedWithNext;
            const showTimestamp = !groupedWithNext;
            const seenBy = seenByMessageId.get(msg.id) ?? [];
            const visibleSeen = seenBy.slice(0, MAX_SEEN_AVATARS);
            const extraSeenCount = Math.max(0, seenBy.length - MAX_SEEN_AVATARS);
            const formattedTime = formatMessageTime(msg.createdAt);

            return (
              <div
                key={msg.id}
                className={cn(index === 0 ? '' : groupedWithPrev ? 'mt-0.5' : 'mt-3')}
              >
                {showSenderName ? (
                  <span
                    data-testid={`message-sender-${msg.id}`}
                    className="mb-1 block pl-10 text-[11px] font-medium text-muted-foreground"
                  >
                    {msg.senderDisplayName}
                  </span>
                ) : null}

                <div
                  data-testid={`message-bubble-${msg.id}`}
                  className={cn('flex items-end gap-2', isOwn ? 'justify-end' : 'justify-start')}
                >
                  {!isOwn ? (
                    showAvatar ? (
                      <Avatar className="size-7 shrink-0">
                        {msg.sender?.image ? (
                          <AvatarImage src={msg.sender.image} alt={msg.senderDisplayName} />
                        ) : null}
                        <AvatarFallback className="text-[10px]">
                          {isDeletedSender
                            ? 'DU'
                            : getUserInitials(msg.senderDisplayName, msg.sender?.username ?? 'U')}
                        </AvatarFallback>
                      </Avatar>
                    ) : (
                      <span className="size-7 shrink-0" aria-hidden="true" />
                    )
                  ) : null}

                  <div
                    className={cn(
                      'flex max-w-[78%] flex-col sm:max-w-[66%]',
                      isOwn ? 'items-end' : 'items-start',
                    )}
                  >
                    {msg.storySnapshot || msg.hasStorySnapshot ? (
                      <StorySnapshotCard
                        snapshot={msg.storySnapshot ?? UNAVAILABLE_STORY_SNAPSHOT}
                        isOwn={isOwn}
                        currentUserId={currentUserId}
                        messageId={msg.id}
                      />
                    ) : null}

                    <div
                      title={formattedTime || undefined}
                      className={cn(
                        'w-fit max-w-full rounded-[18px] px-3.5 py-2 text-[14px] leading-relaxed',
                        isOwn
                          ? cn(
                            'bg-primary text-primary-foreground',
                            groupedWithPrev && 'rounded-tr-[6px]',
                            groupedWithNext && 'rounded-br-[6px]',
                          )
                          : cn(
                            'bg-secondary text-foreground',
                            groupedWithPrev && 'rounded-tl-[6px]',
                            groupedWithNext && 'rounded-bl-[6px]',
                          ),
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                    </div>
                  </div>
                </div>

                {showTimestamp ? (
                  <span
                    className={cn(
                      'mt-0.5 block text-[10px] text-muted-foreground',
                      isOwn ? 'pr-1 text-right' : 'pl-10 text-left',
                    )}
                  >
                    {formattedTime}
                  </span>
                ) : null}

                {/* Messenger-style Seen Avatar Row */}
                {visibleSeen.length > 0 ? (
                  <div
                    data-testid={`seen-avatars-${msg.id}`}
                    className="mt-1 flex items-center justify-end gap-0.5 pr-0.5"
                  >
                    {visibleSeen.map((viewer) => (
                      <span
                        key={viewer.userId}
                        title={`Seen by ${viewer.name}`}
                        aria-label={`Seen by ${viewer.name}`}
                        data-testid={`seen-avatar-${viewer.username}`}
                        className="inline-flex"
                      >
                        <Avatar className="size-4 ring-1 ring-card">
                          {viewer.image ? (
                            <AvatarImage src={viewer.image} alt={`Seen by ${viewer.name}`} />
                          ) : null}
                          <AvatarFallback className="text-[8px] font-semibold">
                            {getUserInitials(viewer.name, viewer.username)}
                          </AvatarFallback>
                        </Avatar>
                      </span>
                    ))}
                    {extraSeenCount > 0 ? (
                      <span
                        title={`Seen by ${seenBy.map((v) => v.name).join(', ')}`}
                        className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-1 text-[9px] font-semibold text-muted-foreground"
                      >
                        +{extraSeenCount}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {/* Messenger-style Animated Wavy Typing Bubble inside the message stream */}
        {isAnyoneTyping && typingAccessibleLabel ? (
          <div
            data-testid="typing-indicator"
            aria-live="polite"
            className="mt-2.5 flex items-end gap-2"
          >
            <Avatar className="size-7 shrink-0">
              {firstTyper?.image ? (
                <AvatarImage src={firstTyper.image} alt={firstTyper.name} />
              ) : null}
              <AvatarFallback className="text-[10px]">
                {firstTyper ? getUserInitials(firstTyper.name, firstTyper.username) : '...'}
              </AvatarFallback>
            </Avatar>

            <div className="relative inline-flex items-center gap-1 rounded-[18px] rounded-bl-[4px] bg-secondary px-3.5 py-3">
              <span
                aria-hidden="true"
                className="messenger-typing-dot size-1.5 rounded-full bg-muted-foreground/80"
                style={{ animationDelay: '0ms' }}
              />
              <span
                aria-hidden="true"
                className="messenger-typing-dot size-1.5 rounded-full bg-muted-foreground/80"
                style={{ animationDelay: '160ms' }}
              />
              <span
                aria-hidden="true"
                className="messenger-typing-dot size-1.5 rounded-full bg-muted-foreground/80"
                style={{ animationDelay: '320ms' }}
              />
              <span className="sr-only">{typingAccessibleLabel}</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Eviction or Deleted-Partner Notice */}
      {evictedNotice ? (
        <div
          role="alert"
          data-testid="eviction-banner"
          className="flex shrink-0 items-center gap-2 border-t border-destructive/30 bg-destructive/10 px-4 py-3 text-xs font-medium text-destructive"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{evictedNotice}</span>
        </div>
      ) : !conversation.canSend ? (
        <div
          role="status"
          data-testid="deleted-partner-banner"
          className="flex shrink-0 items-center gap-2 border-t border-border bg-muted/60 px-4 py-3 text-xs text-muted-foreground"
        >
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>
            You can no longer send messages in this conversation because the other user deleted
            their account.
          </span>
        </div>
      ) : null}

      {/* Strictly Text-Only Messenger Pill Composer (Exact vertical alignment) */}
      <form
        onSubmit={handleFormSubmit}
        data-testid="message-composer"
        className="shrink-0 border-t border-border bg-card px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-4"
      >
        {sendError ? (
          <p role="alert" className="mb-1.5 text-xs text-destructive">
            {sendError}
          </p>
        ) : null}

        {draft.length >= LIMITS.MESSAGE_BODY_MAX_LENGTH - 200 ? (
          <p className="mb-1 text-right text-[11px] text-muted-foreground">
            {charsLeft} characters left
          </p>
        ) : null}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={handleDraftChange}
            onKeyDown={handleKeyDown}
            onBlur={onTypingStopped}
            disabled={composerDisabled || sending}
            maxLength={LIMITS.MESSAGE_BODY_MAX_LENGTH}
            aria-label="Write a text message"
            placeholder={
              composerDisabled ? 'Messaging is unavailable in this conversation' : 'Aa'
            }
            data-testid="message-input"
            className="block max-h-[120px] min-h-10 flex-1 resize-none rounded-[20px] border border-transparent bg-secondary/80 px-4 py-2.5 text-sm leading-5 text-foreground placeholder:text-muted-foreground transition-colors focus:border-input focus:bg-background focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          />

          <Button
            type="submit"
            size="icon"
            disabled={composerDisabled || sending || draft.trim().length === 0}
            aria-label="Send message"
            data-testid="send-message-button"
            className="size-10 shrink-0 rounded-full"
          >
            <Send className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </form>
    </section>
  );
}
