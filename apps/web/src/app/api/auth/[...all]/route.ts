import { createAuthRouteHandlers } from '@/lib/auth-route-handler';

export const dynamic = 'force-dynamic';

const handlers = createAuthRouteHandlers();

export const GET = handlers.GET;
export const POST = handlers.POST;
