import { createProfileUpdateRouteHandler } from '@/lib/account-route-handlers';

export const dynamic = 'force-dynamic';

export const PATCH = createProfileUpdateRouteHandler();
