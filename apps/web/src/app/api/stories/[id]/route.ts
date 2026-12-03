import {
  createStoryDeleteHandler,
  createStoryDetailGetHandler,
} from '@/lib/story-route-handlers';

export const runtime = 'nodejs';

export const GET = createStoryDetailGetHandler();
export const DELETE = createStoryDeleteHandler();
