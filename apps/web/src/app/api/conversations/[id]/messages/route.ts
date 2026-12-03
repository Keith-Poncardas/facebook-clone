import {
  createConversationMessagesGetHandler,
  createConversationMessagesPostHandler,
} from '@/lib/messaging-route-handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = createConversationMessagesGetHandler();
export const POST = createConversationMessagesPostHandler();
