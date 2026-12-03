import { createRealtimeTokenPostHandler } from '@/lib/realtime-token-route';

export const dynamic = 'force-dynamic';

export const POST = createRealtimeTokenPostHandler();
