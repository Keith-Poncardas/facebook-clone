import {
  createDeleteCommentRouteHandler,
  createEditCommentRouteHandler,
} from '@/lib/comment-route-handlers';

export const PATCH = createEditCommentRouteHandler();
export const DELETE = createDeleteCommentRouteHandler();
