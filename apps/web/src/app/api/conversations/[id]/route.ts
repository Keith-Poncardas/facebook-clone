import {
  createConversationDetailGetHandler,
  createConversationRenamePatchHandler,
} from '@/lib/messaging-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createConversationDetailGetHandler();
export const PATCH = createConversationRenamePatchHandler();
