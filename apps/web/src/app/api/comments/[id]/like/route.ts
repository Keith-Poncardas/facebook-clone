import {
  createLikeCommentRouteHandler,
  createUnlikeCommentRouteHandler,
} from '@/lib/comment-route-handlers';

export const POST = createLikeCommentRouteHandler();
export const DELETE = createUnlikeCommentRouteHandler();
