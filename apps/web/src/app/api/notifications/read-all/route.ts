import { createNotificationsReadAllPostHandler } from '@/lib/notification-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createNotificationsReadAllPostHandler();
