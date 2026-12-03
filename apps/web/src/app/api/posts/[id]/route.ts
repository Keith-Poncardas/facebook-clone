import {
  createDeletePostRouteHandler,
  createGetPostRouteHandler,
  createUpdatePostRouteHandler,
} from '@/lib/post-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createGetPostRouteHandler();
export const PATCH = createUpdatePostRouteHandler();
export const DELETE = createDeletePostRouteHandler();
