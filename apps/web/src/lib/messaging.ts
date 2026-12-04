import {
  and,
  asc,
  conversationParticipants,
  conversations,
  count,
  type Database,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  mediaAssets,
  messages,
  ne,
  or,
  PUBLIC_USER_COLUMNS,
  sql,
  stories,
  users,
} from '@repo/db';
import {
  AppError,
  type ConversationType,
  LIMITS,
  type ParticipantRole,
  type RealtimeConversationReadEvent,
  type RealtimeEvictEvent,
  type RealtimeMessageEvent,
} from '@repo/shared';
import {
  type AddGroupMembersResultDto,
  buildDirectPairKey,
  type ConversationLastMessageDto,
  type ConversationParticipantDto,
  type ConversationSummaryDto,
  type CreateDirectConversationResultDto,
  decodeConversationCursor,
  decodeMessageCursor,
  DELETED_USER_DISPLAY_NAME,
  encodeConversationCursor,
  encodeMessageCursor,
  formatConversationDisplayName,
  type LeaveGroupResultDto,
  type MarkConversationReadResultDto,
  type MessageDto,
  type MessageSenderDto,
  type MessageStorySnapshotDto,
  type PaginatedConversationsDto,
  type PaginatedMessagesDto,
  type RemoveGroupMemberResultDto,
} from './messaging-types';
import { publishEvictEvent, publishMessageEvent, publishReadEvent } from './realtime-publisher';
import { getStoryRingStatusMap } from './story-rings';

export interface MessagingServiceDeps {
  db: Database;
  publishMessage?: (payload: RealtimeMessageEvent) => Promise<boolean>;
  publishRead?: (payload: RealtimeConversationReadEvent) => Promise<boolean>;
  publishEvict?: (payload: RealtimeEvictEvent) => Promise<boolean>;
  now?: () => Date;
}

export interface ListConversationsOptions {
  cursor?: string;
  limit?: number;
}

export interface ListMessagesOptions {
  cursor?: string;
  limit?: number;
}

type DbExecutor = Pick<
  Database,
  'select' | 'selectDistinctOn' | 'insert' | 'update' | 'delete' | 'execute'
>;

interface BaseConversationRow {
  id: string;
  type: ConversationType;
  name: string | null;
  lastMessageAt: Date | null;
  createdAt: Date;
  myRole: ParticipantRole;
}

function clampPageSize(limit: number | undefined, fallback: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return fallback;
  }
  return Math.min(LIMITS.MAX_PAGE_SIZE, Math.max(1, Math.floor(limit)));
}

/**
 * Counts unread messages across all conversations for a viewer using the
 * per-participant `last_read_at` watermark (excluding the viewer's own sends).
 */
export async function getUnreadMessagesCount(db: DbExecutor, userId: string): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(messages)
    .innerJoin(
      conversationParticipants,
      and(
        eq(conversationParticipants.conversationId, messages.conversationId),
        eq(conversationParticipants.userId, userId),
      ),
    )
    .where(
      and(
        gt(messages.createdAt, conversationParticipants.lastReadAt),
        or(isNull(messages.senderId), ne(messages.senderId, userId)),
      ),
    );

  return Number(row?.value ?? 0);
}

/**
 * Batched, zero-N+1 hydration for one or more conversations visible to `viewerId`.
 * Selects strictly safe public user columns (never `email` or auth fields).
 */
async function hydrateConversations(
  db: DbExecutor,
  viewerId: string,
  baseRows: readonly BaseConversationRow[],
): Promise<ConversationSummaryDto[]> {
  if (baseRows.length === 0) {
    return [];
  }

  const conversationIds = baseRows.map((row) => row.id);

  const [participantRows, lastMessageRows, unreadRows] = await Promise.all([
    db
      .select({
        conversationId: conversationParticipants.conversationId,
        userId: conversationParticipants.userId,
        role: conversationParticipants.role,
        joinedAt: conversationParticipants.joinedAt,
        lastReadAt: conversationParticipants.lastReadAt,
        name: users.name,
        username: users.username,
        image: users.image,
      })
      .from(conversationParticipants)
      .innerJoin(users, eq(users.id, conversationParticipants.userId))
      .where(inArray(conversationParticipants.conversationId, conversationIds))
      .orderBy(
        asc(conversationParticipants.joinedAt),
        asc(conversationParticipants.userId),
      ),

    db
      .selectDistinctOn([messages.conversationId], {
        conversationId: messages.conversationId,
        id: messages.id,
        senderId: messages.senderId,
        body: messages.body,
        hasStorySnapshot: messages.hasStorySnapshot,
        createdAt: messages.createdAt,
        senderName: users.name,
      })
      .from(messages)
      .leftJoin(users, eq(users.id, messages.senderId))
      .where(inArray(messages.conversationId, conversationIds))
      .orderBy(
        messages.conversationId,
        desc(messages.createdAt),
        desc(messages.id),
      ),

    db
      .select({
        conversationId: messages.conversationId,
        unreadCount: count(),
      })
      .from(messages)
      .innerJoin(
        conversationParticipants,
        and(
          eq(conversationParticipants.conversationId, messages.conversationId),
          eq(conversationParticipants.userId, viewerId),
        ),
      )
      .where(
        and(
          inArray(messages.conversationId, conversationIds),
          gt(messages.createdAt, conversationParticipants.lastReadAt),
          or(isNull(messages.senderId), ne(messages.senderId, viewerId)),
        ),
      )
      .groupBy(messages.conversationId),
  ]);

  const uniqueParticipantIds = Array.from(new Set(participantRows.map((row) => row.userId)));
  const storyRingMap = await getStoryRingStatusMap(db, viewerId, uniqueParticipantIds);

  const participantsByConv = new Map<string, ConversationParticipantDto[]>();
  for (const row of participantRows) {
    const list = participantsByConv.get(row.conversationId) ?? [];
    list.push({
      userId: row.userId,
      name: row.name,
      username: row.username,
      image: row.image,
      storyRing: storyRingMap[row.userId] ?? 'none',
      role: row.role,
      joinedAt: row.joinedAt.toISOString(),
      lastReadAt: row.lastReadAt.toISOString(),
    });
    participantsByConv.set(row.conversationId, list);
  }

  const lastMessageByConv = new Map<string, ConversationLastMessageDto>();
  for (const row of lastMessageRows) {
    lastMessageByConv.set(row.conversationId, {
      id: row.id,
      senderId: row.senderId,
      senderDisplayName: row.senderId && row.senderName ? row.senderName : DELETED_USER_DISPLAY_NAME,
      body: row.body,
      hasStorySnapshot: row.hasStorySnapshot,
      createdAt: row.createdAt.toISOString(),
    });
  }

  const unreadByConv = new Map<string, number>();
  for (const row of unreadRows) {
    unreadByConv.set(row.conversationId, Number(row.unreadCount ?? 0));
  }

  return baseRows.map((row) => {
    const participants = participantsByConv.get(row.id) ?? [];
    const otherParticipant =
      row.type === 'DIRECT'
        ? (participants.find((participant) => participant.userId !== viewerId) ?? null)
        : null;

    const otherUser: MessageSenderDto | null = otherParticipant
      ? {
          id: otherParticipant.userId,
          name: otherParticipant.name,
          username: otherParticipant.username,
          image: otherParticipant.image,
          storyRing: otherParticipant.storyRing ?? 'none',
        }
      : null;

    const canSend = row.type === 'GROUP' ? true : otherUser !== null;

    return {
      id: row.id,
      type: row.type,
      name: row.name,
      displayName: formatConversationDisplayName({
        type: row.type,
        name: row.name,
        otherUser,
      }),
      myRole: row.myRole,
      participantCount: participants.length,
      participants,
      otherUser,
      lastMessage: lastMessageByConv.get(row.id) ?? null,
      lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
      unreadCount: unreadByConv.get(row.id) ?? 0,
      canSend,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

async function assertConversationMember(
  db: DbExecutor,
  conversationId: string,
  viewerId: string,
): Promise<BaseConversationRow> {
  const [conv] = await db
    .select({
      id: conversations.id,
      type: conversations.type,
      name: conversations.name,
      lastMessageAt: conversations.lastMessageAt,
      createdAt: conversations.createdAt,
    })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);

  if (!conv) {
    throw AppError.notFound('Conversation not found.');
  }

  const [membership] = await db
    .select({ role: conversationParticipants.role })
    .from(conversationParticipants)
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, viewerId),
      ),
    )
    .limit(1);

  if (!membership) {
    throw AppError.forbidden('You are not a participant of this conversation.');
  }

  return {
    ...conv,
    myRole: membership.role,
  };
}

/**
 * Keyset-paginated messaging inbox ordered by `(COALESCE(last_message_at, created_at) DESC, id DESC)`.
 */
export async function listConversations(
  deps: MessagingServiceDeps,
  viewerId: string,
  options: ListConversationsOptions = {},
): Promise<PaginatedConversationsDto> {
  const pageSize = clampPageSize(options.limit, LIMITS.DEFAULT_PAGE_SIZE);
  const sortExpr = sql<Date>`COALESCE(${conversations.lastMessageAt}, ${conversations.createdAt})`;

  const conditions = [eq(conversationParticipants.userId, viewerId)];

  if (options.cursor) {
    const decoded = decodeConversationCursor(options.cursor);
    if (!decoded) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }
    conditions.push(
      sql`(COALESCE(${conversations.lastMessageAt}, ${conversations.createdAt}) < ${decoded.sortAt}::timestamptz OR (COALESCE(${conversations.lastMessageAt}, ${conversations.createdAt}) = ${decoded.sortAt}::timestamptz AND ${conversations.id} < ${decoded.id}::uuid))`,
    );
  }

  const [rows, totalUnreadMessages] = await Promise.all([
    deps.db
      .select({
        id: conversations.id,
        type: conversations.type,
        name: conversations.name,
        lastMessageAt: conversations.lastMessageAt,
        createdAt: conversations.createdAt,
        myRole: conversationParticipants.role,
      })
      .from(conversationParticipants)
      .innerJoin(conversations, eq(conversations.id, conversationParticipants.conversationId))
      .where(and(...conditions))
      .orderBy(desc(sortExpr), desc(conversations.id))
      .limit(pageSize + 1),
    getUnreadMessagesCount(deps.db, viewerId),
  ]);

  const hasMore = rows.length > pageSize;
  const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
  const items = await hydrateConversations(deps.db, viewerId, pageRows);

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeConversationCursor({
          sortAt: (lastRow.lastMessageAt ?? lastRow.createdAt).toISOString(),
          id: lastRow.id,
        })
      : null;

  return {
    items,
    nextCursor,
    totalUnreadMessages,
  };
}

export async function getConversationDetail(
  deps: MessagingServiceDeps,
  conversationId: string,
  viewerId: string,
): Promise<ConversationSummaryDto> {
  const baseRow = await assertConversationMember(deps.db, conversationId, viewerId);
  const [hydrated] = await hydrateConversations(deps.db, viewerId, [baseRow]);
  if (!hydrated) {
    throw AppError.notFound('Conversation not found.');
  }
  return hydrated;
}

/**
 * Concurrency-safe 1-on-1 DM creation/lookup using canonical `direct_pair_key`.
 */
export async function createOrGetDirectConversation(
  deps: MessagingServiceDeps,
  viewerId: string,
  recipientId: string,
): Promise<CreateDirectConversationResultDto> {
  if (viewerId === recipientId) {
    throw AppError.validation(
      [{ path: 'recipientId', message: 'Cannot start a direct conversation with yourself.' }],
      'Invalid direct conversation request.',
    );
  }

  const [recipient] = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, recipientId))
    .limit(1);

  if (!recipient) {
    throw AppError.notFound('Recipient user not found.');
  }

  const directPairKey = buildDirectPairKey(viewerId, recipientId);
  const now = (deps.now ?? (() => new Date()))();

  const { conversationId, created } = await deps.db.transaction(async (tx) => {
    const inserted = await tx
      .insert(conversations)
      .values({
        type: 'DIRECT',
        directPairKey,
        name: null,
        createdById: viewerId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: conversations.id });

    let convId = inserted[0]?.id;
    const wasCreated = Boolean(convId);

    if (!convId) {
      const [existing] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.directPairKey, directPairKey))
        .limit(1);

      if (!existing) {
        throw AppError.conflict('Unable to create or locate direct conversation.');
      }
      convId = existing.id;
    }

    await tx
      .insert(conversationParticipants)
      .values([
        {
          conversationId: convId,
          userId: viewerId,
          role: 'MEMBER',
          lastReadAt: now,
          joinedAt: now,
        },
        {
          conversationId: convId,
          userId: recipientId,
          role: 'MEMBER',
          lastReadAt: now,
          joinedAt: now,
        },
      ])
      .onConflictDoNothing();

    return { conversationId: convId, created: wasCreated };
  });

  const conversation = await getConversationDetail(deps, conversationId, viewerId);
  return { conversation, created };
}

/**
 * Creates a new GROUP conversation (max 50 total members including creator).
 * Creator is assigned the `ADMIN` role.
 */
export async function createGroupConversation(
  deps: MessagingServiceDeps,
  creatorId: string,
  input: { name: string; memberIds: readonly string[] },
): Promise<ConversationSummaryDto> {
  if (input.memberIds.includes(creatorId)) {
    throw AppError.validation(
      [{ path: 'memberIds', message: 'Do not include yourself in initial group members.' }],
      'Invalid group creation payload.',
    );
  }

  const uniqueMemberIds = Array.from(new Set(input.memberIds));
  if (uniqueMemberIds.length === 0) {
    throw AppError.validation(
      [{ path: 'memberIds', message: 'Select at least one group member.' }],
      'Invalid group creation payload.',
    );
  }

  if (uniqueMemberIds.length + 1 > LIMITS.GROUP_CHAT_MAX_MEMBERS) {
    throw AppError.validation(
      [
        {
          path: 'memberIds',
          message: `A group chat can have at most ${LIMITS.GROUP_CHAT_MAX_MEMBERS} total members.`,
        },
      ],
      'Group member limit exceeded.',
    );
  }

  const existingUsers = await deps.db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, uniqueMemberIds));

  if (existingUsers.length !== uniqueMemberIds.length) {
    throw AppError.notFound('One or more selected users were not found.');
  }

  const now = (deps.now ?? (() => new Date()))();
  const memberJoinedAt = new Date(now.getTime() + 1);

  const conversationId = await deps.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(conversations)
      .values({
        type: 'GROUP',
        directPairKey: null,
        name: input.name,
        createdById: creatorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: conversations.id });

    if (!created) {
      throw new Error('Failed to insert group conversation.');
    }

    await tx.insert(conversationParticipants).values([
      {
        conversationId: created.id,
        userId: creatorId,
        role: 'ADMIN',
        lastReadAt: now,
        joinedAt: now,
      },
      ...uniqueMemberIds.map((memberId) => ({
        conversationId: created.id,
        userId: memberId,
        role: 'MEMBER' as const,
        lastReadAt: memberJoinedAt,
        joinedAt: memberJoinedAt,
      })),
    ]);

    return created.id;
  });

  return getConversationDetail(deps, conversationId, creatorId);
}

/**
 * ADMIN-only group rename.
 */
export async function renameGroupConversation(
  deps: MessagingServiceDeps,
  conversationId: string,
  actorId: string,
  input: { name: string },
): Promise<ConversationSummaryDto> {
  const baseRow = await assertConversationMember(deps.db, conversationId, actorId);

  if (baseRow.type !== 'GROUP') {
    throw AppError.badRequest('Direct conversations cannot be renamed.');
  }
  if (baseRow.myRole !== 'ADMIN') {
    throw AppError.forbidden('Only group admins can rename the group.');
  }

  const now = (deps.now ?? (() => new Date()))();
  await deps.db
    .update(conversations)
    .set({ name: input.name, updatedAt: now })
    .where(eq(conversations.id, conversationId));

  return getConversationDetail(deps, conversationId, actorId);
}

/**
 * ADMIN-only group member addition protected by `FOR UPDATE` row lock to strictly
 * enforce the 50-member group cap even under concurrent requests.
 */
export async function addGroupMembers(
  deps: MessagingServiceDeps,
  conversationId: string,
  actorId: string,
  input: { memberIds: readonly string[] },
): Promise<AddGroupMembersResultDto> {
  const uniqueRequested = Array.from(new Set(input.memberIds));
  if (uniqueRequested.length === 0) {
    throw AppError.validation(
      [{ path: 'memberIds', message: 'At least one member ID is required.' }],
      'Invalid add members payload.',
    );
  }

  const now = (deps.now ?? (() => new Date()))();

  const addedUserIds = await deps.db.transaction(async (tx) => {
    const [lockedConv] = await tx
      .select({ id: conversations.id, type: conversations.type })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update');

    if (!lockedConv) {
      throw AppError.notFound('Conversation not found.');
    }
    if (lockedConv.type !== 'GROUP') {
      throw AppError.badRequest('Cannot add members to a direct conversation.');
    }

    const currentParticipants = await tx
      .select({
        userId: conversationParticipants.userId,
        role: conversationParticipants.role,
      })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, conversationId));

    const actorMembership = currentParticipants.find((p) => p.userId === actorId);
    if (!actorMembership) {
      throw AppError.forbidden('You are not a participant of this conversation.');
    }
    if (actorMembership.role !== 'ADMIN') {
      throw AppError.forbidden('Only group admins can add members.');
    }

    const existingUsers = await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, uniqueRequested));

    if (existingUsers.length !== uniqueRequested.length) {
      throw AppError.notFound('One or more selected users were not found.');
    }

    const existingSet = new Set(currentParticipants.map((p) => p.userId));
    const toAdd = uniqueRequested.filter((id) => !existingSet.has(id));

    if (currentParticipants.length + toAdd.length > LIMITS.GROUP_CHAT_MAX_MEMBERS) {
      throw AppError.conflict(
        `Group chats cannot exceed ${LIMITS.GROUP_CHAT_MAX_MEMBERS} members.`,
      );
    }

    if (toAdd.length > 0) {
      await tx.insert(conversationParticipants).values(
        toAdd.map((userId) => ({
          conversationId,
          userId,
          role: 'MEMBER' as const,
          lastReadAt: now,
          joinedAt: now,
        })),
      );

      await tx
        .update(conversations)
        .set({ updatedAt: now })
        .where(eq(conversations.id, conversationId));
    }

    return toAdd;
  });

  const conversation = await getConversationDetail(deps, conversationId, actorId);
  return { conversation, addedUserIds };
}

/**
 * ADMIN-only group member removal. Publishes `rt:control:evict` post-commit so
 * `apps/realtime` immediately evicts the removed member's sockets from `conv:<id>`.
 */
export async function removeGroupMember(
  deps: MessagingServiceDeps,
  conversationId: string,
  actorId: string,
  targetUserId: string,
): Promise<RemoveGroupMemberResultDto> {
  if (actorId === targetUserId) {
    throw AppError.badRequest('Use the leave endpoint to leave a group conversation.');
  }

  const now = (deps.now ?? (() => new Date()))();

  await deps.db.transaction(async (tx) => {
    const [lockedConv] = await tx
      .select({ id: conversations.id, type: conversations.type })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update');

    if (!lockedConv) {
      throw AppError.notFound('Conversation not found.');
    }
    if (lockedConv.type !== 'GROUP') {
      throw AppError.badRequest('Cannot remove members from a direct conversation.');
    }

    const [actorMembership] = await tx
      .select({ role: conversationParticipants.role })
      .from(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, actorId),
        ),
      )
      .limit(1);

    if (!actorMembership) {
      throw AppError.forbidden('You are not a participant of this conversation.');
    }
    if (actorMembership.role !== 'ADMIN') {
      throw AppError.forbidden('Only group admins can remove members.');
    }

    const deleted = await tx
      .delete(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, targetUserId),
        ),
      )
      .returning({ userId: conversationParticipants.userId });

    if (deleted.length === 0) {
      throw AppError.notFound('Target user is not a member of this group.');
    }

    await tx
      .update(conversations)
      .set({ updatedAt: now })
      .where(eq(conversations.id, conversationId));
  });

  const publishEvict = deps.publishEvict ?? publishEvictEvent;
  await publishEvict({
    userId: targetUserId,
    conversationId,
    reason: 'removed',
  });

  return {
    removed: true,
    conversationId,
    userId: targetUserId,
  };
}

/**
 * Member leaves a GROUP conversation inside a `FOR UPDATE` transaction:
 * - If 0 members remain, deletes the empty group conversation.
 * - Else if no `ADMIN` remains, promotes the oldest remaining member (`joined_at ASC, user_id ASC`).
 * - Post-commit publishes `rt:control:evict` (`reason: 'left'`).
 */
export async function leaveGroupConversation(
  deps: MessagingServiceDeps,
  conversationId: string,
  actorId: string,
): Promise<LeaveGroupResultDto> {
  const now = (deps.now ?? (() => new Date()))();

  const outcome = await deps.db.transaction(async (tx) => {
    const [lockedConv] = await tx
      .select({ id: conversations.id, type: conversations.type })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('update');

    if (!lockedConv) {
      throw AppError.notFound('Conversation not found.');
    }
    if (lockedConv.type !== 'GROUP') {
      throw AppError.badRequest('Direct conversations cannot be left.');
    }

    const deleted = await tx
      .delete(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, actorId),
        ),
      )
      .returning({ userId: conversationParticipants.userId });

    if (deleted.length === 0) {
      throw AppError.forbidden('You are not a participant of this conversation.');
    }

    const remaining = await tx
      .select({
        userId: conversationParticipants.userId,
        role: conversationParticipants.role,
      })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, conversationId))
      .orderBy(
        asc(conversationParticipants.joinedAt),
        asc(conversationParticipants.userId),
      );

    if (remaining.length === 0) {
      await tx.delete(conversations).where(eq(conversations.id, conversationId));
      return {
        groupDeleted: true,
        promotedAdminUserId: null as string | null,
      };
    }

    const hasAdmin = remaining.some((participant) => participant.role === 'ADMIN');
    let promotedAdminUserId: string | null = null;

    if (!hasAdmin && remaining[0]) {
      promotedAdminUserId = remaining[0].userId;
      await tx
        .update(conversationParticipants)
        .set({ role: 'ADMIN' })
        .where(
          and(
            eq(conversationParticipants.conversationId, conversationId),
            eq(conversationParticipants.userId, promotedAdminUserId),
          ),
        );
    }

    await tx
      .update(conversations)
      .set({ updatedAt: now })
      .where(eq(conversations.id, conversationId));

    return {
      groupDeleted: false,
      promotedAdminUserId,
    };
  });

  const publishEvict = deps.publishEvict ?? publishEvictEvent;
  await publishEvict({
    userId: actorId,
    conversationId,
    reason: 'left',
  });

  return {
    left: true,
    conversationId,
    groupDeleted: outcome.groupDeleted,
    promotedAdminUserId: outcome.promotedAdminUserId,
  };
}

function createUnavailableStorySnapshot(): MessageStorySnapshotDto {
  return {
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
}

/**
 * Batched, zero-N+1 hydration of story snapshots for a page of conversation messages.
 * Strictly enforces visibility BEFORE expiry so unauthorized viewers never learn
 * content, metadata, or expiration timing of another user's PRIVATE story.
 */
async function hydrateMessageStorySnapshots(
  db: DbExecutor,
  viewerId: string,
  rows: ReadonlyArray<{
    id: string;
    hasStorySnapshot: boolean;
    storyId: string | null;
  }>,
  now: Date,
): Promise<Map<string, MessageStorySnapshotDto | null>> {
  const result = new Map<string, MessageStorySnapshotDto | null>();
  const referencedStoryIds = Array.from(
    new Set(
      rows
        .filter((row) => row.hasStorySnapshot && typeof row.storyId === 'string')
        .map((row) => row.storyId as string),
    ),
  );

  if (referencedStoryIds.length === 0) {
    for (const row of rows) {
      result.set(row.id, row.hasStorySnapshot ? createUnavailableStorySnapshot() : null);
    }
    return result;
  }

  const storyRows = await db
    .select({
      id: stories.id,
      authorId: stories.authorId,
      type: stories.type,
      visibility: stories.visibility,
      mediaAssetId: stories.mediaAssetId,
      textContent: stories.textContent,
      backgroundStyle: stories.backgroundStyle,
      expiresAt: stories.expiresAt,
    })
    .from(stories)
    .where(inArray(stories.id, referencedStoryIds));

  const authorIds = Array.from(new Set(storyRows.map((story) => story.authorId)));
  const mediaAssetIds = Array.from(
    new Set(
      storyRows
        .map((story) => story.mediaAssetId)
        .filter((id): id is string => typeof id === 'string'),
    ),
  );

  const [authorRows, assetRows] = await Promise.all([
    authorIds.length > 0
      ? db.select(PUBLIC_USER_COLUMNS).from(users).where(inArray(users.id, authorIds))
      : Promise.resolve([]),
    mediaAssetIds.length > 0
      ? db
          .select({
            id: mediaAssets.id,
            secureUrl: mediaAssets.secureUrl,
          })
          .from(mediaAssets)
          .where(inArray(mediaAssets.id, mediaAssetIds))
      : Promise.resolve([]),
  ]);

  const storyById = new Map(storyRows.map((story) => [story.id, story]));
  const authorById = new Map(authorRows.map((author) => [author.id, author]));
  const assetById = new Map(assetRows.map((asset) => [asset.id, asset]));
  const nowMs = now.getTime();

  for (const row of rows) {
    if (!row.hasStorySnapshot) {
      result.set(row.id, null);
      continue;
    }

    if (!row.storyId) {
      result.set(row.id, createUnavailableStorySnapshot());
      continue;
    }

    const story = storyById.get(row.storyId);
    if (!story) {
      result.set(row.id, createUnavailableStorySnapshot());
      continue;
    }

    // Privacy check BEFORE expiry: non-author cannot probe or view a PRIVATE story.
    if (story.visibility === 'PRIVATE' && story.authorId !== viewerId) {
      result.set(row.id, createUnavailableStorySnapshot());
      continue;
    }

    const author = authorById.get(story.authorId);

    // Expired stories stay in PostgreSQL so Messenger deterministically renders "Story expired"
    // without exposing expired media URLs or text content.
    if (story.expiresAt.getTime() <= nowMs) {
      result.set(row.id, {
        status: 'expired',
        storyId: story.id,
        authorId: story.authorId,
        authorName: author?.name ?? null,
        authorUsername: author?.username ?? null,
        type: null,
        imageUrl: null,
        textContent: null,
        backgroundStyle: null,
        expiresAt: story.expiresAt.toISOString(),
      });
      continue;
    }

    const asset = story.mediaAssetId ? assetById.get(story.mediaAssetId) : undefined;
    result.set(row.id, {
      status: 'available',
      storyId: story.id,
      authorId: story.authorId,
      authorName: author?.name ?? null,
      authorUsername: author?.username ?? null,
      type: story.type,
      imageUrl: story.type === 'IMAGE' ? (asset?.secureUrl ?? null) : null,
      textContent: story.type === 'TEXT' ? story.textContent : null,
      backgroundStyle: story.type === 'TEXT' ? story.backgroundStyle : null,
      expiresAt: story.expiresAt.toISOString(),
    });
  }

  return result;
}

/**
 * Cursor-paginated reverse-chronological message history `(created_at DESC, id DESC)`.
 * Renders anonymized deleted senders (`sender_id = NULL`) as `"Deleted User"` and
 * batch-hydrates visibility- and expiry-aware story reply snapshots with zero N+1 queries.
 */
export async function listConversationMessages(
  deps: MessagingServiceDeps,
  conversationId: string,
  viewerId: string,
  options: ListMessagesOptions = {},
): Promise<PaginatedMessagesDto> {
  await assertConversationMember(deps.db, conversationId, viewerId);

  const pageSize = clampPageSize(options.limit, 30);
  const conditions = [eq(messages.conversationId, conversationId)];

  if (options.cursor) {
    const decoded = decodeMessageCursor(options.cursor);
    if (!decoded) {
      throw AppError.badRequest('Invalid pagination cursor.');
    }
    const cursorDate = new Date(decoded.createdAt);
    conditions.push(
      or(
        lt(messages.createdAt, cursorDate),
        and(eq(messages.createdAt, cursorDate), lt(messages.id, decoded.id)),
      )!,
    );
  }

  const rows = await deps.db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      senderId: messages.senderId,
      body: messages.body,
      hasStorySnapshot: messages.hasStorySnapshot,
      storyId: messages.storyId,
      createdAt: messages.createdAt,
      senderName: users.name,
      senderUsername: users.username,
      senderImage: users.image,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.senderId))
    .where(and(...conditions))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(pageSize + 1);

  const hasMore = rows.length > pageSize;
  const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
  const now = (deps.now ?? (() => new Date()))();
  const snapshotByMessageId = await hydrateMessageStorySnapshots(deps.db, viewerId, pageRows, now);

  const items: MessageDto[] = pageRows.map((row) => {
    const hasSender = Boolean(row.senderId && row.senderName && row.senderUsername);
    const sender: MessageSenderDto | null = hasSender
      ? {
          id: row.senderId!,
          name: row.senderName!,
          username: row.senderUsername!,
          image: row.senderImage ?? null,
        }
      : null;

    return {
      id: row.id,
      conversationId: row.conversationId,
      senderId: row.senderId,
      sender,
      senderDisplayName: sender ? sender.name : DELETED_USER_DISPLAY_NAME,
      body: row.body,
      hasStorySnapshot: row.hasStorySnapshot,
      storySnapshot: snapshotByMessageId.get(row.id) ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  });

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeMessageCursor({
          createdAt: lastRow.createdAt.toISOString(),
          id: lastRow.id,
        })
      : null;

  return { items, nextCursor };
}

/**
 * Persists a strictly text-only message in PostgreSQL, updates `last_message_at` and
 * sender's `last_read_at`, and publishes `rt:events:message` post-commit.
 * NEVER creates rows in `notifications`.
 */
export async function sendConversationMessage(
  deps: MessagingServiceDeps,
  conversationId: string,
  sender: MessageSenderDto,
  input: { body: string },
): Promise<MessageDto> {
  const now = (deps.now ?? (() => new Date()))();

  const { insertedMessage, participantUserIds } = await deps.db.transaction(async (tx) => {
    const [conv] = await tx
      .select({ id: conversations.id, type: conversations.type })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (!conv) {
      throw AppError.notFound('Conversation not found.');
    }

    const participants = await tx
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, conversationId));

    const userIds = participants.map((p) => p.userId);
    if (!userIds.includes(sender.id)) {
      throw AppError.forbidden('You are not a participant of this conversation.');
    }

    if (conv.type === 'DIRECT' && userIds.length < 2) {
      throw AppError.conflict(
        'This conversation is unavailable because the other user deleted their account.',
      );
    }

    const [created] = await tx
      .insert(messages)
      .values({
        conversationId,
        senderId: sender.id,
        body: input.body,
        createdAt: now,
      })
      .returning({
        id: messages.id,
        conversationId: messages.conversationId,
        senderId: messages.senderId,
        body: messages.body,
        createdAt: messages.createdAt,
      });

    if (!created) {
      throw new Error('Failed to persist message.');
    }

    await tx
      .update(conversations)
      .set({
        lastMessageAt: created.createdAt,
        updatedAt: created.createdAt,
      })
      .where(eq(conversations.id, conversationId));

    await tx
      .update(conversationParticipants)
      .set({ lastReadAt: created.createdAt })
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, sender.id),
        ),
      );

    return {
      insertedMessage: created,
      participantUserIds: userIds,
    };
  });

  const createdAtIso = insertedMessage.createdAt.toISOString();

  const publishMessage = deps.publishMessage ?? publishMessageEvent;
  await publishMessage({
    conversationId,
    recipientUserIds: participantUserIds,
    message: {
      id: insertedMessage.id,
      conversationId,
      senderId: sender.id,
      senderName: sender.name,
      senderUsername: sender.username,
      senderImage: sender.image,
      body: insertedMessage.body,
      createdAt: createdAtIso,
    },
  });

  return {
    id: insertedMessage.id,
    conversationId,
    senderId: sender.id,
    sender,
    senderDisplayName: sender.name,
    body: insertedMessage.body,
    hasStorySnapshot: false,
    storySnapshot: null,
    createdAt: createdAtIso,
  };
}

/**
 * Updates the viewer's `last_read_at` watermark for a conversation and returns the
 * refreshed total unread messages count across all conversations.
 */
export async function markConversationRead(
  deps: MessagingServiceDeps,
  conversationId: string,
  viewerId: string,
): Promise<MarkConversationReadResultDto> {
  await assertConversationMember(deps.db, conversationId, viewerId);

  const now = (deps.now ?? (() => new Date()))();
  await deps.db
    .update(conversationParticipants)
    .set({ lastReadAt: now })
    .where(
      and(
        eq(conversationParticipants.conversationId, conversationId),
        eq(conversationParticipants.userId, viewerId),
      ),
    );

  const lastReadAtIso = now.toISOString();
  const publishRead = deps.publishRead ?? publishReadEvent;
  await publishRead({
    conversationId,
    userId: viewerId,
    lastReadAt: lastReadAtIso,
  });

  const totalUnreadMessages = await getUnreadMessagesCount(deps.db, viewerId);

  return {
    conversationId,
    lastReadAt: lastReadAtIso,
    totalUnreadMessages,
  };
}
