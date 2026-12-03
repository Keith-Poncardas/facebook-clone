import { getDb } from '@repo/db';
import {
  AppError,
  createOriginalPostSchema,
  editPostSchema,
  feedQuerySchema,
  profilePostsQuerySchema,
  sharePostBodySchema,
} from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { handleApiError } from './api-error';
import { type ActiveSession, readSessionFromHeaders, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';
import {
  type PaginatedPostsResponse,
  type PostDto,
  type PostLikeMutationResult,
  type SharePostMutationResult,
} from './post-types';
import {
  createPost,
  type CreatePostServiceInput,
  deletePost,
  type DeletePostServiceResult,
  getPostByIdForViewer,
  likePost,
  type ListNewsfeedOptions,
  listNewsfeedPosts,
  listUserPosts,
  type ListUserPostsOptions,
  sharePost,
  type SharePostServiceInput,
  unlikePost,
  updatePost,
  type UpdatePostServiceInput,
} from './posts';

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

async function parseOptionalJsonBody(request: Request): Promise<unknown> {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return {};
  }
  try {
    return JSON.parse(rawText) as unknown;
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

export interface CreatePostRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  create?: (actorId: string, input: CreatePostServiceInput) => Promise<PostDto>;
}

export function createPostRouteHandler(deps: CreatePostRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const create =
    deps.create ??
    ((actorId, input) =>
      createPost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        input,
      ));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const rawBody = await parseJsonBody(request);
      const parsed = createOriginalPostSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid post payload.');
      }

      const post = await create(active.user.id, parsed.data);
      return noStoreJson({ post }, 201);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/posts' });
    }
  };
}

export interface GetPostRouteDeps {
  readSession?: (headers: Headers) => Promise<ActiveSession | null>;
  getPost?: (postId: string, viewerId: string | null) => Promise<PostDto | null>;
}

export function createGetPostRouteHandler(deps: GetPostRouteDeps = {}) {
  const loadOptionalSession =
    deps.readSession ?? ((headers) => readSessionFromHeaders(headers));
  const getPost =
    deps.getPost ??
    ((postId, viewerId) => getPostByIdForViewer({ db: getDb() }, postId, viewerId));

  return async function GET(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      const { id } = await context.params;
      const active = await loadOptionalSession(request.headers);
      const post = await getPost(id, active?.user.id ?? null);
      if (!post) {
        throw AppError.notFound('Post not found.');
      }
      return noStoreJson({ post });
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/posts/[id]' });
    }
  };
}

export interface UpdatePostRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  update?: (actorId: string, postId: string, input: UpdatePostServiceInput) => Promise<PostDto>;
}

export function createUpdatePostRouteHandler(deps: UpdatePostRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const update =
    deps.update ??
    ((actorId, postId, input) =>
      updatePost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        postId,
        input,
      ));

  return async function PATCH(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const rawBody = await parseJsonBody(request);
      const parsed = editPostSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(mapZodIssues(parsed.error.issues), 'Invalid post update payload.');
      }

      const post = await update(active.user.id, id, parsed.data);
      return noStoreJson({ post });
    } catch (error) {
      return handleApiError(error, { route: 'PATCH /api/posts/[id]' });
    }
  };
}

export interface DeletePostRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  remove?: (actorId: string, postId: string) => Promise<DeletePostServiceResult>;
}

export function createDeletePostRouteHandler(deps: DeletePostRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const remove =
    deps.remove ??
    ((actorId, postId) =>
      deletePost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        postId,
      ));

  return async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await remove(active.user.id, id);
      return noStoreJson({
        deleted: result.deleted,
        postId: result.postId,
      });
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/posts/[id]' });
    }
  };
}

export interface ListUserPostsRouteDeps {
  readSession?: (headers: Headers) => Promise<ActiveSession | null>;
  list?: (
    username: string,
    viewerId: string | null,
    options: ListUserPostsOptions,
  ) => Promise<PaginatedPostsResponse>;
}

export function createListUserPostsRouteHandler(deps: ListUserPostsRouteDeps = {}) {
  const loadOptionalSession =
    deps.readSession ?? ((headers) => readSessionFromHeaders(headers));
  const list =
    deps.list ??
    ((username, viewerId, options) =>
      listUserPosts({ db: getDb() }, username, viewerId, options));

  return async function GET(
    request: Request,
    context: { params: Promise<{ username: string }> },
  ): Promise<NextResponse> {
    try {
      const { username } = await context.params;
      const url = new URL(request.url);
      const parsedQuery = profilePostsQuerySchema.safeParse({
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      });

      if (!parsedQuery.success) {
        throw AppError.validation(
          mapZodIssues(parsedQuery.error.issues),
          'Invalid pagination query parameters.',
        );
      }

      const active = await loadOptionalSession(request.headers);
      const result = await list(username, active?.user.id ?? null, parsedQuery.data);
      return noStoreJson(result);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/users/[username]/posts' });
    }
  };
}

export interface GetFeedRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listFeed?: (viewerId: string, options: ListNewsfeedOptions) => Promise<PaginatedPostsResponse>;
}

export function createGetFeedRouteHandler(deps: GetFeedRouteDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const listFeed =
    deps.listFeed ?? ((viewerId, options) => listNewsfeedPosts({ db: getDb() }, viewerId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const url = new URL(request.url);
      const parsedQuery = feedQuerySchema.safeParse({
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      });

      if (!parsedQuery.success) {
        throw AppError.validation(
          mapZodIssues(parsedQuery.error.issues),
          'Invalid feed pagination query parameters.',
        );
      }

      const result = await listFeed(active.user.id, parsedQuery.data);
      return noStoreJson(result);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/feed' });
    }
  };
}

export interface PostLikeRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  mutate?: (actorId: string, postId: string) => Promise<PostLikeMutationResult>;
}

export function createLikePostRouteHandler(deps: PostLikeRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const mutate =
    deps.mutate ??
    ((actorId, postId) =>
      likePost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        postId,
      ));

  return async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await mutate(active.user.id, id);
      return noStoreJson(result);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/posts/[id]/like' });
    }
  };
}

export function createUnlikePostRouteHandler(deps: PostLikeRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const mutate =
    deps.mutate ??
    ((actorId, postId) =>
      unlikePost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        postId,
      ));

  return async function DELETE(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const result = await mutate(active.user.id, id);
      return noStoreJson(result);
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/posts/[id]/like' });
    }
  };
}

export interface SharePostRouteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  share?: (
    actorId: string,
    targetPostId: string,
    input: SharePostServiceInput,
  ) => Promise<SharePostMutationResult>;
}

export function createSharePostRouteHandler(deps: SharePostRouteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const share =
    deps.share ??
    ((actorId, targetPostId, input) =>
      sharePost(
        {
          db: getDb(),
          redis: getRedisClient(),
        },
        actorId,
        targetPostId,
        input,
      ));

  return async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> },
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const rawBody = await parseOptionalJsonBody(request);
      const parsed = sharePostBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid share post payload.',
        );
      }

      const result = await share(active.user.id, id, parsed.data);
      return noStoreJson(result, 201);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/posts/[id]/share' });
    }
  };
}
