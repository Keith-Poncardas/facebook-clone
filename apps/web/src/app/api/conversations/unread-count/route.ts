import { createUnreadCountGetHandler } from '@/lib/messaging-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createUnreadCountGetHandler();
