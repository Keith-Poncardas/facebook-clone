import { createStoriesPostHandler } from '@/lib/story-route-handlers';

export const runtime = 'nodejs';

export const POST = createStoriesPostHandler();
