import { getDb } from '@repo/db';
import { AppError, listNotificationsQuerySchema, uuidSchema } from '@repo/shared';
import { getRedisClient } from '@repo/shared/server';
import { NextResponse } from 'next/server';
import { handleApiError } from './api-error';
import { type ActiveSession, requireApiSession } from './auth-guards';
import { assertSameOrigin } from './csrf';
import {
  type MarkAllNotificationsReadResponse,
  type MarkNotificationReadResponse,
  type PaginatedNotificationsResponse,
} from './notification-types';
import {
  getUnreadNotificationsCount,
  listNotifications,
  type ListNotificationsOptions,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationRedisClientLike,
} from './notifications';

export interface NotificationRouteIdContext {
  params: Promise<{ id: string }>;
}

function noStoreJson<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function mapZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
    message: issue.message,
  }));
}

function getSafeRedis(): NotificationRedisClientLike | null {
  try {
    return getRedisClient();
  } catch {
    return null;
  }
}

export interface ListNotificationsRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  list?: (
    viewerId: string,
    options: ListNotificationsOptions,
  ) => Promise<PaginatedNotificationsResponse>;
}

/**
 * `GET /api/notifications?cursor=&limit=&filter=all|unread`
 */
export function createNotificationsGetHandler(deps: ListNotificationsRouteDeps = {}) {
  const getSession = deps.requireSession ?? requireApiSession;
  const runList =
    deps.list ??
    ((viewerId: string, options: ListNotificationsOptions) =>
      listNotifications({ db: getDb(), redis: getSafeRedis() }, viewerId, options));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const session = await getSession(request.headers);
      const { searchParams } = new URL(request.url);

      const parsed = listNotificationsQuerySchema.safeParse({
        cursor: searchParams.get('cursor') ?? undefined,
        limit: searchParams.get('limit') ?? undefined,
        filter: searchParams.get('filter') ?? undefined,
      });

      if (!parsed.success) {
        throw AppError.validation(
          mapZodIssues(parsed.error.issues),
          'Invalid notification query parameters.',
        );
      }

      const result = await runList(session.user.id, {
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
        filter: parsed.data.filter,
      });

      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error);
    }
  };
}

export interface UnreadNotificationsCountRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  getUnreadCount?: (viewerId: string) => Promise<number>;
}

/**
 * `GET /api/notifications/unread-count`
 */
export function createNotificationsUnreadCountGetHandler(
  deps: UnreadNotificationsCountRouteDeps = {},
) {
  const getSession = deps.requireSession ?? requireApiSession;
  const runGetUnreadCount =
    deps.getUnreadCount ??
    ((viewerId: string) =>
      getUnreadNotificationsCount({ db: getDb(), redis: getSafeRedis() }, viewerId));

  return async function GET(request: Request): Promise<NextResponse> {
    try {
      const session = await getSession(request.headers);
      const unreadCount = await runGetUnreadCount(session.user.id);
      return noStoreJson({ unreadCount }, 200);
    } catch (error) {
      return handleApiError(error);
    }
  };
}

export interface MarkNotificationReadRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  checkOrigin?: (request: Request) => void;
  markRead?: (viewerId: string, notificationId: string) => Promise<MarkNotificationReadResponse>;
}

/**
 * `PATCH /api/notifications/[id]/read`
 */
export function createNotificationReadPatchHandler(deps: MarkNotificationReadRouteDeps = {}) {
  const getSession = deps.requireSession ?? requireApiSession;
  const checkOrigin = deps.checkOrigin ?? assertSameOrigin;
  const runMarkRead =
    deps.markRead ??
    ((viewerId: string, notificationId: string) =>
      markNotificationRead({ db: getDb(), redis: getSafeRedis() }, viewerId, notificationId));

  return async function PATCH(
    request: Request,
    context: NotificationRouteIdContext,
  ): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await getSession(request.headers);
      const { id } = await context.params;

      const parsedId = uuidSchema.safeParse(id);
      if (!parsedId.success) {
        throw AppError.validation(
          [{ path: 'id', message: 'Must be a valid UUID.' }],
          'Invalid notification ID.',
        );
      }

      const result = await runMarkRead(session.user.id, parsedId.data);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error);
    }
  };
}

export interface MarkAllNotificationsReadRouteDeps {
  requireSession?: (headers: Headers) => Promise<ActiveSession>;
  checkOrigin?: (request: Request) => void;
  markAllRead?: (viewerId: string) => Promise<MarkAllNotificationsReadResponse>;
}

/**
 * `POST /api/notifications/read-all`
 */
export function createNotificationsReadAllPostHandler(
  deps: MarkAllNotificationsReadRouteDeps = {},
) {
  const getSession = deps.requireSession ?? requireApiSession;
  const checkOrigin = deps.checkOrigin ?? assertSameOrigin;
  const runMarkAllRead =
    deps.markAllRead ??
    ((viewerId: string) =>
      markAllNotificationsRead({ db: getDb(), redis: getSafeRedis() }, viewerId));

  return async function POST(request: Request): Promise<NextResponse> {
    try {
      checkOrigin(request);
      const session = await getSession(request.headers);
      const result = await runMarkAllRead(session.user.id);
      return noStoreJson(result, 200);
    } catch (error) {
      return handleApiError(error);
    }
  };
}
