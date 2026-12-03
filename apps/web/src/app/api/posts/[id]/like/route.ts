import {
  createLikePostRouteHandler,
  createUnlikePostRouteHandler,
} from '@/lib/post-route-handlers';

export const POST = createLikePostRouteHandler();
export const DELETE = createUnlikePostRouteHandler();
