import { createStoriesFeedGetHandler } from '@/lib/story-route-handlers';

export const runtime = 'nodejs';

export const GET = createStoriesFeedGetHandler();
