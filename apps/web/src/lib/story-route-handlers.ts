import { getDb } from '@repo/db';
import {
  AppError,
  type CreateStoryInput,
  createStorySchema,
  type ReplyToStoryInput,
  replyToStorySchema,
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
import { type MessageSenderDto } from './messaging-types';
import {
  createStory,
  deleteStory,
  getStoryById,
  getUserActiveStories,
  listStoryFeed,
  listStoryViews,
  recordStoryView,
  replyToStory,
  toggleStoryHeart,
} from './stories';
import {
  type CreateStoryResponseDto,
  type DeleteStoryResponseDto,
  type RecordStoryViewResponseDto,
  type ReplyToStoryResponseDto,
  type StoryDetailResponseDto,
  type StoryFeedResponseDto,
  type StoryViewsListResponseDto,
  type ToggleStoryHeartResponseDto,
  type UserStoriesResponseDto,
} from './story-types';

export interface StoryIdRouteContext {
  params: Promise<{ id: string }>;
}

export interface StoryUsernameRouteContext {
  params: Promise<{ username: string }>;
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

function mapZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
    message: issue.message,
  }));
}

function parseUuidParam(rawValue: string | undefined, paramName = 'storyId'): string {
  const parsed = uuidSchema.safeParse(rawValue);
  if (!parsed.success) {
    throw AppError.validation(
      [{ path: paramName, message: `${paramName} must be a valid UUID.` }],
      `Invalid ${paramName}.`,
    );
  }
  return parsed.data;
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw AppError.badRequest('Request body must be valid JSON.');
  }
}

// ---------------------------------------------------------------------------
// POST /api/stories
// ---------------------------------------------------------------------------
export interface StoriesPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  rateLimit?: (userId: string) => Promise<RateLimitResult>;
  create?: (authorId: string, input: CreateStoryInput) => Promise<CreateStoryResponseDto>;
}

export function createStoriesPostHandler(deps: StoriesPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRateLimit =
    deps.rateLimit ??
    ((userId) => checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.storiesCreate, userId));
  const runCreate =
    deps.create ?? ((authorId, input) => createStory({ db: getDb() }, authorId, input));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);

      const rateResult = await runRateLimit(active.user.id);
      if (!rateResult.allowed) {
        return createRateLimitResponse(rateResult);
      }

      const rawBody = await parseJsonBody(request);
      const parsed = createStorySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid story creation payload.',
        );
      }

      const result = await runCreate(active.user.id, parsed.data);
      return noStoreJson(result, 201, buildRateLimitHeaders(rateResult));
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/stories' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/stories/feed
// ---------------------------------------------------------------------------
export interface StoriesFeedGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listFeed?: (viewerId: string) => Promise<StoryFeedResponseDto>;
}

export function createStoriesFeedGetHandler(deps: StoriesFeedGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runListFeed =
    deps.listFeed ?? ((viewerId) => listStoryFeed({ db: getDb() }, viewerId));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const data = await runListFeed(active.user.id);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/stories/feed' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/stories/users/[username]
// ---------------------------------------------------------------------------
export interface UserStoriesGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getByUsername?: (viewerId: string, username: string) => Promise<UserStoriesResponseDto>;
}

export function createUserStoriesGetHandler(deps: UserStoriesGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runGetByUsername =
    deps.getByUsername ??
    ((viewerId, username) => getUserActiveStories({ db: getDb() }, viewerId, username));

  return async function GET(
    request: Request,
    context: StoryUsernameRouteContext,
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { username } = await context.params;
      const data = await runGetByUsername(active.user.id, username);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/stories/users/[username]' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/stories/[id]
// ---------------------------------------------------------------------------
export interface StoryDetailGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getById?: (viewerId: string, storyId: string) => Promise<StoryDetailResponseDto>;
}

export function createStoryDetailGetHandler(deps: StoryDetailGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runGetById =
    deps.getById ?? ((viewerId, storyId) => getStoryById({ db: getDb() }, viewerId, storyId));

  return async function GET(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const data = await runGetById(active.user.id, storyId);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/stories/[id]' });
    }
  };
}

// ---------------------------------------------------------------------------
// DELETE /api/stories/[id]
// ---------------------------------------------------------------------------
export interface StoryDeleteDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  remove?: (viewerId: string, storyId: string) => Promise<DeleteStoryResponseDto>;
}

export function createStoryDeleteHandler(deps: StoryDeleteDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRemove =
    deps.remove ?? ((viewerId, storyId) => deleteStory({ db: getDb() }, viewerId, storyId));

  return async function DELETE(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const data = await runRemove(active.user.id, storyId);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'DELETE /api/stories/[id]' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/stories/[id]/view
// ---------------------------------------------------------------------------
export interface StoryViewPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  recordView?: (viewerId: string, storyId: string) => Promise<RecordStoryViewResponseDto>;
}

export function createStoryViewPostHandler(deps: StoryViewPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRecordView =
    deps.recordView ??
    ((viewerId, storyId) => recordStoryView({ db: getDb() }, viewerId, storyId));

  return async function POST(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const data = await runRecordView(active.user.id, storyId);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/stories/[id]/view' });
    }
  };
}

// ---------------------------------------------------------------------------
// GET /api/stories/[id]/views
// ---------------------------------------------------------------------------
export interface StoryViewsGetDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  listViews?: (viewerId: string, storyId: string) => Promise<StoryViewsListResponseDto>;
}

export function createStoryViewsGetHandler(deps: StoryViewsGetDeps = {}) {
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runListViews =
    deps.listViews ?? ((viewerId, storyId) => listStoryViews({ db: getDb() }, viewerId, storyId));

  return async function GET(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      const active = await loadSession(request.headers);
      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const data = await runListViews(active.user.id, storyId);
      return noStoreJson(data, 200);
    } catch (error) {
      return handleApiError(error, { route: 'GET /api/stories/[id]/views' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/stories/[id]/heart
// ---------------------------------------------------------------------------
export interface StoryHeartPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  rateLimit?: (userId: string) => Promise<RateLimitResult>;
  toggleHeart?: (viewerId: string, storyId: string) => Promise<ToggleStoryHeartResponseDto>;
}

export function createStoryHeartPostHandler(deps: StoryHeartPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRateLimit =
    deps.rateLimit ??
    ((userId) => checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.storyHeartsToggle, userId));
  const runToggleHeart =
    deps.toggleHeart ??
    ((viewerId, storyId) => toggleStoryHeart({ db: getDb() }, viewerId, storyId));

  return async function POST(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);

      const rateResult = await runRateLimit(active.user.id);
      if (!rateResult.allowed) {
        return createRateLimitResponse(rateResult);
      }

      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const data = await runToggleHeart(active.user.id, storyId);
      return noStoreJson(data, 200, buildRateLimitHeaders(rateResult));
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/stories/[id]/heart' });
    }
  };
}

// ---------------------------------------------------------------------------
// POST /api/stories/[id]/reply
// ---------------------------------------------------------------------------
export interface StoryReplyPostDeps {
  assertOrigin?: (request: Request) => void;
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  rateLimit?: (userId: string) => Promise<RateLimitResult>;
  reply?: (
    sender: MessageSenderDto,
    storyId: string,
    input: ReplyToStoryInput,
  ) => Promise<ReplyToStoryResponseDto>;
}

export function createStoryReplyPostHandler(deps: StoryReplyPostDeps = {}) {
  const checkOrigin = deps.assertOrigin ?? assertSameOrigin;
  const loadSession = deps.requireSession ?? ((headers) => requireApiSession(headers));
  const runRateLimit =
    deps.rateLimit ??
    ((userId) => checkRateLimit(getRedisClient(), RATE_LIMIT_POLICIES.storyRepliesSend, userId));
  const runReply =
    deps.reply ??
    ((sender, storyId, input) => replyToStory({ db: getDb() }, sender, storyId, input));

  return async function POST(
    request: Request,
    context: StoryIdRouteContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const active = await loadSession(request.headers);

      const rateResult = await runRateLimit(active.user.id);
      if (!rateResult.allowed) {
        return createRateLimitResponse(rateResult);
      }

      const { id } = await context.params;
      const storyId = parseUuidParam(id, 'storyId');
      const rawBody = await parseJsonBody(request);
      const parsed = replyToStorySchema.safeParse(rawBody);
      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid story reply payload.',
        );
      }

      const sender: MessageSenderDto = {
        id: active.user.id,
        name: active.user.name,
        username: active.user.username,
        image: active.user.image,
      };
      const data = await runReply(sender, storyId, parsed.data);
      const status = data.deduplicated ? 200 : 201;
      return noStoreJson(data, status, buildRateLimitHeaders(rateResult));
    } catch (error) {
      return handleApiError(error, { route: 'POST /api/stories/[id]/reply' });
    }
  };
}
