import {
  createCreateCommentRouteHandler,
  createListPostCommentsRouteHandler,
} from '@/lib/comment-route-handlers';

export const GET = createListPostCommentsRouteHandler();
export const POST = createCreateCommentRouteHandler();
