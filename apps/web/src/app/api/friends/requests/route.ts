import {
  createListFriendRequestsRouteHandler,
  createSendFriendRequestRouteHandler,
} from '@/lib/social-route-handlers';

export const dynamic = 'force-dynamic';

export const GET = createListFriendRequestsRouteHandler();
export const POST = createSendFriendRequestRouteHandler();
