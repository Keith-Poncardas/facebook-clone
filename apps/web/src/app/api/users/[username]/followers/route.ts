import { createPublicSocialListRouteHandler } from '@/lib/social-route-handlers';

export const dynamic = 'force-dynamic';

export const GET = createPublicSocialListRouteHandler('followers');
