import { getDb } from '@repo/db';
import {
  AppError,
  createCommentSchema,
  editCommentSchema,
  listCommentsQuerySchema,
  toggleRepliesDisabledSchema,
} from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { handleApiError } from './api-error';
import { type ActiveSession, readSessionFromHeaders, requireApiSession } from './auth-guards';
import {
  type CommentLikeMutationResult,
  type CreateCommentMutationResult,
  type DeleteCommentMutationResult,
  type EditCommentMutationResult,
  type PaginatedCommentsResponse,
  type ToggleRepliesDisabledMutationResult,
} from './comment-types';
import {
  createComment,
  type CreateCommentServiceInput,
  deleteComment,
  editComment,
  type EditCommentServiceInput,
  likeComment,
  listPostComments,
  type ListPostCommentsOptions,
  setCommentRepliesDisabled,
  unlikeComment,
} from './comments';
import { assertSameOrigin } from './csrf';

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

function mapZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
    message: issue.message,
  }));
}

function noStoreJson<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export interface RouteIdContext {
  params: Promise<{ id: string }>;
}

export interface ListPostCommentsRouteDeps {
  readSession?: (headers: Headers) => Promise<ActiveSession | null>;
  list?: (
    postId: string,
    viewerId: string | null,
    options: ListPostCommentsOptions,
  ) => Promise<PaginatedCommentsResponse>;
}

export function createListPostCommentsRouteHandler(deps: ListPostCommentsRouteDeps = {}) {
  const loadSession = deps.readSession ?? ((headers) => readSessionFromHeaders(headers));
  const list =
    deps.list ??
    ((postId, viewerId, options) => listPostComments({ db: getDb() }, postId, viewerId, options));

  return async function GET(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      const { id } = await context.params;
      const session = await loadSession(request.headers);
      const url = new URL(request.url);
      const rawQuery = {
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      };

      const parsed = listCommentsQuerySchema.safeParse(rawQuery);
      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid comments query parameters.');
      }

      const result = await list(id, session?.user.id ?? null, {
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
      });
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/posts/[id]/comments' });
    }
  };
}

export interface CreateCommentRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  create?: (
    actorId: string,
    postId: string,
    input: CreateCommentServiceInput,
  ) => Promise<CreateCommentMutationResult>;
}

export function createCreateCommentRouteHandler(deps: CreateCommentRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const create =
    deps.create ??
    ((actorId, postId, input) =>
      createComment(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        postId,
        input,
      ));

  return async function POST(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const body = await parseJsonBody(request);
      const parsed = createCommentSchema.safeParse(body);

      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid comment payload.');
      }

      const result = await create(session.user.id, id, {
        content: parsed.data.content,
        parentCommentId: parsed.data.parentCommentId ?? null,
      });
      return noStoreJson(result, 201);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/posts/[id]/comments' });
    }
  };
}

export interface EditCommentRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  edit?: (
    actorId: string,
    commentId: string,
    input: EditCommentServiceInput,
  ) => Promise<EditCommentMutationResult>;
}

export function createEditCommentRouteHandler(deps: EditCommentRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const edit =
    deps.edit ?? ((actorId, commentId, input) => editComment({ db: getDb() }, actorId, commentId, input));

  return async function PATCH(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const body = await parseJsonBody(request);
      const parsed = editCommentSchema.safeParse(body);

      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid comment update payload.');
      }

      const result = await edit(session.user.id, id, { content: parsed.data.content });
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'PATCH /api/comments/[id]' });
    }
  };
}

export interface DeleteCommentRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  remove?: (actorId: string, commentId: string) => Promise<DeleteCommentMutationResult>;
}

export function createDeleteCommentRouteHandler(deps: DeleteCommentRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const remove =
    deps.remove ?? ((actorId, commentId) => deleteComment({ db: getDb() }, actorId, commentId));

  return async function DELETE(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await remove(session.user.id, id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/comments/[id]' });
    }
  };
}

export interface ToggleRepliesDisabledRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  toggle?: (
    actorId: string,
    commentId: string,
    repliesDisabled: boolean,
  ) => Promise<ToggleRepliesDisabledMutationResult>;
}

export function createToggleRepliesDisabledRouteHandler(
  deps: ToggleRepliesDisabledRouteDeps = {},
) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const toggle =
    deps.toggle ??
    ((actorId, commentId, repliesDisabled) =>
      setCommentRepliesDisabled({ db: getDb() }, actorId, commentId, repliesDisabled));

  return async function PATCH(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const body = await parseJsonBody(request);
      const parsed = toggleRepliesDisabledSchema.safeParse(body);

      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid repliesDisabled payload.',
        );
      }

      const result = await toggle(session.user.id, id, parsed.data.repliesDisabled);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'PATCH /api/comments/[id]/replies-disabled' });
    }
  };
}

export interface CommentLikeRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  mutate?: (actorId: string, commentId: string) => Promise<CommentLikeMutationResult>;
}

export function createLikeCommentRouteHandler(deps: CommentLikeRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const mutate =
    deps.mutate ??
    ((actorId, commentId) =>
      likeComment({ db: getDb(), redis: getRedisClient() }, actorId, commentId));

  return async function POST(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await mutate(session.user.id, id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/comments/[id]/like' });
    }
  };
}

export function createUnlikeCommentRouteHandler(deps: CommentLikeRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const mutate =
    deps.mutate ??
    ((actorId, commentId) =>
      unlikeComment({ db: getDb(), redis: getRedisClient() }, actorId, commentId));

  return async function DELETE(request: Request, context: RouteIdContext): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await mutate(session.user.id, id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/comments/[id]/like' });
    }
  };
}
