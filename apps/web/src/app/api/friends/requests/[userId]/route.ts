import { createCancelFriendRequestRouteHandler } from '@/lib/social-route-handlers';

export const dynamic = 'force-dynamic';

export const DELETE = createCancelFriendRequestRouteHandler();
