import { createListUserPostsRouteHandler } from '@/lib/post-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createListUserPostsRouteHandler();
