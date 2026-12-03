import { getDb } from '@repo/db';
import {
  addGroupMembersSchema,
  AppError,
  createDirectConversationSchema,
  createGroupConversationSchema,
  cursorPaginationSchema,
  renameGroupSchema,
  sendMessageSchema,
  uuidSchema,
} from '@repo/shared';
import {
  buildRateLimitHeaders,
  checkRateLimit,
  getRedisClient,
  RATE_LIMIT_POLICIES,
  type RateLimitResult,
} from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { createRateLimitResponse, handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';
import {
  addGroupMembers,
  createGroupConversation,
  createOrGetDirectConversation,
  getConversationDetail,
  getUnreadMessagesCount,
  leaveGroupConversation,
  listConversationMessages,
  listConversations,
  markConversationRead,
  removeGroupMember,
  renameGroupConversation,
  sendConversationMessage,
} from './messaging';
import {
  type AddGroupMembersResultDto,
  type ConversationSummaryDto,
  type CreateDirectConversationResultDto,
  type LeaveGroupResultDto,
  type MarkConversationReadResultDto,
  type MessageDto,
  type MessageSenderDto,
  type PaginatedConversationsDto,
  type PaginatedMessagesDto,
  type RemoveGroupMemberResultDto,
} from './messaging-types';

function mapZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
    message: issue.message,
  }));
}

function noStoreJson<T>(
  data: T,
  status = 200,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(extraHeaders ?? {}),
    },
  });
}

function parseUuidParam(rawValue: string | undefined, paramName: string): string {
  const parsed = uuidSchema.safeParse(rawValue);
  if (!parsed.success) {
    throw AppError.validation(
      [{ path: paramName, message: `${paramName} must be a valid UUID.` }],
      `Invalid ${paramName}.`,
    );
  }
  return parsed.data;
}

function assertJsonContentType(request: Request): void {
  const rawContentType = request.headers.get('content-type') ?? '';
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mediaType !== 'application/json') {
    throw AppError.unsupportedMediaType(
      'Messages are text-only JSON payloads; file and media attachments are not supported.',
    );
  }
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

function parsePaginationQuery(request: Request, defaultLimit: number) {
  const url = new URL(request.url);
  const rawCursor = url.searchParams.get('cursor') ?? undefined;
  const rawLimit = url.searchParams.get('limit') ?? String(defaultLimit);
  const parsed = cursorPaginationSchema.safeParse({
    cursor: rawCursor,
    limit: rawLimit,
  });
  if (!parsed.success) {
    throw AppError.validation(
      mapZodIssues(parsed.error.issues),
      'Invalid pagination query parameters.',
    );
  }
  return parsed.data;
}

export interface ConversationRouteContext {
  params: Promise<{ id: string }>;
}

export interface ConversationMemberRouteContext {
  params: Promise<{ id: string; userId: string }>;
}

// ---------------------------------------------------------------------------
// GET /api/conversations
// ---------------------------------------------------------------------------
export interface ConversationsGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  list?: (
    viewerId: string,
    options: { cursor?: string; limit?: number },
  ) => Promise<PaginatedConversationsDto>;
}

export function createConversationsGetHandler(deps: ConversationsGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const list =
    deps.list ??
    ((viewerId, options) => listConversations({ db: getDb() }, viewerId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const pagination = parsePaginationQuery(request, 20);
      const data = await list(active.user.id, pagination);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/conversations' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/conversations/unread-count
// ---------------------------------------------------------------------------
export interface UnreadCountGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getUnreadCount?: (viewerId: string) => Promise<number>;
}

export function createUnreadCountGetHandler(deps: UnreadCountGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const getUnreadCount =
    deps.getUnreadCount ?? ((viewerId) => getUnreadMessagesCount(getDb(), viewerId));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const unreadMessagesCount = await getUnreadCount(active.user.id);
      return noStoreJson({ unreadMessagesCount }, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/conversations/unread-count' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/direct
// ---------------------------------------------------------------------------
export interface DirectConversationPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  createDirect?: (
    viewerId: string,
    recipientId: string,
  ) => Promise<CreateDirectConversationResultDto>;
}

export function createDirectConversationPostHandler(deps: DirectConversationPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const createDirect =
    deps.createDirect ??
    ((viewerId, recipientId) =>
      createOrGetDirectConversation({ db: getDb() }, viewerId, recipientId));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = createDirectConversationSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid direct conversation payload.',
        );
      }

      const result = await createDirect(active.user.id, parsed.data.recipientId);
      return noStoreJson(result, result.created ? 201 : 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/direct' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/group
// ---------------------------------------------------------------------------
export interface GroupConversationPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  createGroup?: (
    creatorId: string,
    input: { name: string; memberIds: string[] },
  ) => Promise<ConversationSummaryDto>;
}

export function createGroupConversationPostHandler(deps: GroupConversationPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const createGroup =
    deps.createGroup ??
    ((creatorId, input) => createGroupConversation({ db: getDb() }, creatorId, input));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = createGroupConversationSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid group conversation payload.',
        );
      }

      const conversation = await createGroup(active.user.id, parsed.data);
      return noStoreJson({ conversation }, 201);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/group' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/conversations/[id]
// ---------------------------------------------------------------------------
export interface ConversationDetailGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getDetail?: (conversationId: string, viewerId: string) => Promise<ConversationSummaryDto>;
}

export function createConversationDetailGetHandler(deps: ConversationDetailGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const getDetail =
    deps.getDetail ??
    ((conversationId, viewerId) =>
      getConversationDetail({ db: getDb() }, conversationId, viewerId));

  return async function GET(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const conversation = await getDetail(conversationId, active.user.id);
      return noStoreJson({ conversation }, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/conversations/[id]' });
    }
  };
}

// ---------------------------------------------------------------------------
// PATCH /api/conversations/[id] (Rename Group)
// ---------------------------------------------------------------------------
export interface ConversationRenamePatchDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  renameGroup?: (
    conversationId: string,
    actorId: string,
    input: { name: string },
  ) => Promise<ConversationSummaryDto>;
}

export function createConversationRenamePatchHandler(deps: ConversationRenamePatchDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const renameGroup =
    deps.renameGroup ??
    ((conversationId, actorId, input) =>
      renameGroupConversation({ db: getDb() }, conversationId, actorId, input));

  return async function PATCH(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const rawBody = await parseJsonBody(request);
      const parsed = renameGroupSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid group rename payload.',
        );
      }

      const conversation = await renameGroup(conversationId, active.user.id, parsed.data);
      return noStoreJson({ conversation }, 200);
    } catch (error) {
      return handleApiError(error, { route: 'PATCH /api/conversations/[id]' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/[id]/members (Add Group Members)
// ---------------------------------------------------------------------------
export interface GroupMembersPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  addMembers?: (
    conversationId: string,
    actorId: string,
    input: { memberIds: string[] },
  ) => Promise<AddGroupMembersResultDto>;
}

export function createGroupMembersPostHandler(deps: GroupMembersPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const addMembers =
    deps.addMembers ??
    ((conversationId, actorId, input) =>
      addGroupMembers({ db: getDb() }, conversationId, actorId, input));

  return async function POST(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const rawBody = await parseJsonBody(request);
      const parsed = addGroupMembersSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid add members payload.',
        );
      }

      const result = await addMembers(conversationId, active.user.id, parsed.data);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/[id]/members' });
    }
  };
}

// ---------------------------------------------------------------------------
// DELETE /api/conversations/[id]/members/[userId] (Remove Group Member)
// ---------------------------------------------------------------------------
export interface GroupMemberDeleteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  removeMember?: (
    conversationId: string,
    actorId: string,
    targetUserId: string,
  ) => Promise<RemoveGroupMemberResultDto>;
}

export function createGroupMemberDeleteHandler(deps: GroupMemberDeleteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const removeMember =
    deps.removeMember ??
    ((conversationId, actorId, targetUserId) =>
      removeGroupMember({ db: getDb() }, conversationId, actorId, targetUserId));

  return async function DELETE(
    request: Request,
    context: ConversationMemberRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id, userId } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const targetUserId = parseUuidParam(userId, 'userId');
      const result = await removeMember(conversationId, active.user.id, targetUserId);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/conversations/[id]/members/[userId]' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/[id]/leave (Leave Group)
// ---------------------------------------------------------------------------
export interface GroupLeavePostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  leaveGroup?: (conversationId: string, actorId: string) => Promise<LeaveGroupResultDto>;
}

export function createGroupLeavePostHandler(deps: GroupLeavePostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const leaveGroup =
    deps.leaveGroup ??
    ((conversationId, actorId) =>
      leaveGroupConversation({ db: getDb() }, conversationId, actorId));

  return async function POST(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const result = await leaveGroup(conversationId, active.user.id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/[id]/leave' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/conversations/[id]/messages
// ---------------------------------------------------------------------------
export interface ConversationMessagesGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listMessages?: (
    conversationId: string,
    viewerId: string,
    options: { cursor?: string; limit?: number },
  ) => Promise<PaginatedMessagesDto>;
}

export function createConversationMessagesGetHandler(deps: ConversationMessagesGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const listMessages =
    deps.listMessages ??
    ((conversationId, viewerId, options) =>
      listConversationMessages({ db: getDb() }, conversationId, viewerId, options));

  return async function GET(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const pagination = parsePaginationQuery(request, 30);
      const data = await listMessages(conversationId, active.user.id, pagination);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/conversations/[id]/messages' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/[id]/messages (Strict Text-Only)
// ---------------------------------------------------------------------------
export interface ConversationMessagesPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  rateLimit?: (userId: string) => Promise<RateLimitResult>;
  sendMessage?: (
    conversationId: string,
    sender: MessageSenderDto,
    input: { body: string },
  ) => Promise<MessageDto>;
}

export function createConversationMessagesPostHandler(deps: ConversationMessagesPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRateLimit =
    deps.rateLimit ??
    ((userId) => checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.messagesSend, userId));
  const sendMessage =
    deps.sendMessage ??
    ((conversationId, sender, input) =>
      sendConversationMessage({ db: getDb() }, conversationId, sender, input));

  return async function POST(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');

      const rateResult = await runRateLimit(active.user.id);
      if (!rateResult.allowed) {
        return createRateLimitResponse(rateResult);
      }

      assertJsonContentType(request);
      const rawBody = await parseJsonBody(request);
      const parsed = sendMessageSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid text message payload.',
        );
      }

      const message = await sendMessage(
        conversationId,
        {
          id: active.user.id,
          name: active.user.name,
          username: active.user.username,
          image: active.user.image,
        },
        parsed.data,
      );

      return noStoreJson({ message }, 201, buildRateLimitHeaders(rateResult));
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/[id]/messages' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/conversations/[id]/read
// ---------------------------------------------------------------------------
export interface ConversationReadPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  markRead?: (conversationId: string, viewerId: string) => Promise<MarkConversationReadResultDto>;
}

export function createConversationReadPostHandler(deps: ConversationReadPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const markRead =
    deps.markRead ??
    ((conversationId, viewerId) => markConversationRead({ db: getDb() }, conversationId, viewerId));

  return async function POST(
    request: Request,
    context: ConversationRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const conversationId = parseUuidParam(id, 'conversationId');
      const result = await markRead(conversationId, active.user.id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/conversations/[id]/read' });
    }
  };
}
