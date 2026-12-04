import {
  type ConversationType,
  type MessageStorySnapshotDto,
  type MessageStorySnapshotStatus,
  type ParticipantRole,
  type StoryRingStatus,
  uuidSchema,
} from '@repo/shared';

export type { MessageStorySnapshotDto, MessageStorySnapshotStatus };

export const DELETED_USER_DISPLAY_NAME = 'Deleted User' as const;

export const UNREAD_MESSAGES_EVENT = 'socialbook:unread-messages-updated' as const;
export const MESSENGER_MOBILE_THREAD_EVENT = 'socialbook:messenger-mobile-thread' as const;

export interface UnreadMessagesUpdatedDetail {
  count: number;
}

export interface MessengerMobileThreadDetail {
  open: boolean;
}

/**
 * Dispatches a lightweight client event so AppShell navigation badges stay
 * synchronized when `/messages` marks a conversation read or receives updates.
 */
export function dispatchUnreadMessagesCount(count: number): void {
  if (typeof window === 'undefined') {
    return;
  }
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  window.dispatchEvent(
    new CustomEvent<UnreadMessagesUpdatedDetail>(UNREAD_MESSAGES_EVENT, {
      detail: { count: safeCount },
    }),
  );
}

/**
 * Notifies AppShell when a mobile user enters/exits an active chat thread so the
 * mobile top bar and bottom navigation hide cleanly for an edge-to-edge native chat view.
 */
export function dispatchMessengerMobileThreadOpen(open: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<MessengerMobileThreadDetail>(MESSENGER_MOBILE_THREAD_EVENT, {
      detail: { open },
    }),
  );
}

export interface MessageSenderDto {
  id: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
}

export interface ConversationParticipantDto {
  userId: string;
  name: string;
  username: string;
  image: string | null;
  storyRing?: StoryRingStatus;
  role: ParticipantRole;
  joinedAt: string;
  lastReadAt: string;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  senderId: string | null;
  sender: MessageSenderDto | null;
  senderDisplayName: string;
  body: string;
  hasStorySnapshot?: boolean;
  storySnapshot?: MessageStorySnapshotDto | null;
  createdAt: string;
}

export interface ConversationLastMessageDto {
  id: string;
  senderId: string | null;
  senderDisplayName: string;
  body: string;
  hasStorySnapshot?: boolean;
  createdAt: string;
}

export interface ConversationSummaryDto {
  id: string;
  type: ConversationType;
  name: string | null;
  displayName: string;
  myRole: ParticipantRole;
  participantCount: number;
  participants: ConversationParticipantDto[];
  otherUser: MessageSenderDto | null;
  lastMessage: ConversationLastMessageDto | null;
  lastMessageAt: string | null;
  unreadCount: number;
  canSend: boolean;
  createdAt: string;
}

export interface PaginatedConversationsDto {
  items: ConversationSummaryDto[];
  nextCursor: string | null;
  totalUnreadMessages: number;
}

export interface PaginatedMessagesDto {
  items: MessageDto[];
  nextCursor: string | null;
}

export interface CreateDirectConversationResultDto {
  conversation: ConversationSummaryDto;
  created: boolean;
}

export interface AddGroupMembersResultDto {
  conversation: ConversationSummaryDto;
  addedUserIds: string[];
}

export interface RemoveGroupMemberResultDto {
  removed: true;
  conversationId: string;
  userId: string;
}

export interface LeaveGroupResultDto {
  left: true;
  conversationId: string;
  groupDeleted: boolean;
  promotedAdminUserId: string | null;
}

export interface MarkConversationReadResultDto {
  conversationId: string;
  lastReadAt: string;
  totalUnreadMessages: number;
}

export interface ConversationCursor {
  sortAt: string;
  id: string;
}

export interface MessageCursor {
  createdAt: string;
  id: string;
}

/**
 * Canonical 1-on-1 direct conversation pair key matching PostgreSQL
 * `conversations.direct_pair_key` (`"<low_uuid>:<high_uuid>"`).
 */
export function buildDirectPairKey(userA: string, userB: string): string {
  return userA < userB ? `${userA}:${userB}` : `${userB}:${userA}`;
}

/**
 * Resolves the safe UI title for a conversation.
 * - `GROUP`: uses the group name (falls back to `'Group Chat'`).
 * - `DIRECT`: uses the other participant's display name or `'Deleted User'` if deleted.
 */
export function formatConversationDisplayName(input: {
  type: ConversationType;
  name: string | null;
  otherUser: { name: string } | null;
}): string {
  if (input.type === 'GROUP') {
    const trimmed = input.name?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : 'Group Chat';
  }
  return input.otherUser?.name ?? DELETED_USER_DISPLAY_NAME;
}

function encodeBase64Url(value: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(value, 'utf8').toString('base64url');
  }
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string): string | null {
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(value, 'base64url').toString('utf8');
    }
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const binary = atob(`${base64}${pad}`);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

export function encodeConversationCursor(cursor: ConversationCursor): string {
  return encodeBase64Url(JSON.stringify({ s: cursor.sortAt, i: cursor.id }));
}

export function decodeConversationCursor(raw: string): ConversationCursor | null {
  const decoded = decodeBase64Url(raw.trim());
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as { s?: unknown; i?: unknown };
    if (!isValidIsoTimestamp(parsed.s)) {
      return null;
    }
    const idCheck = uuidSchema.safeParse(parsed.i);
    if (!idCheck.success) {
      return null;
    }
    return {
      sortAt: new Date(parsed.s).toISOString(),
      id: idCheck.data,
    };
  } catch {
    return null;
  }
}

export function encodeMessageCursor(cursor: MessageCursor): string {
  return encodeBase64Url(JSON.stringify({ c: cursor.createdAt, i: cursor.id }));
}

export function decodeMessageCursor(raw: string): MessageCursor | null {
  const decoded = decodeBase64Url(raw.trim());
  if (!decoded) {
    return null;
  }
  try {
    const parsed = JSON.parse(decoded) as { c?: unknown; i?: unknown };
    if (!isValidIsoTimestamp(parsed.c)) {
      return null;
    }
    const idCheck = uuidSchema.safeParse(parsed.i);
    if (!idCheck.success) {
      return null;
    }
    return {
      createdAt: new Date(parsed.c).toISOString(),
      id: idCheck.data,
    };
  } catch {
    return null;
  }
}
