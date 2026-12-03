import { createUploadRouteHandler } from '@/lib/upload-route-handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = createUploadRouteHandler();
