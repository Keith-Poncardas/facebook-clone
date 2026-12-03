import { getDb } from '@repo/db';
import { uuidSchema } from '@repo/shared';
import type { Metadata } from 'next';
import { AppShell } from '@/components/layout/app-shell';
import { MessengerView } from '@/components/messaging/messenger-view';
import { requirePageSession } from '@/lib/auth-guards';
import {
  getConversationDetail,
  listConversationMessages,
  listConversations,
} from '@/lib/messaging';
import { type ConversationSummaryDto, type MessageDto } from '@/lib/messaging-types';
import { getServerUnreadNotificationsCount } from '@/lib/notifications';
import { NOINDEX_ROBOTS } from '@/lib/seo';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Messages',
  robots: NOINDEX_ROBOTS,
  openGraph: null,
  twitter: null,
};

interface MessagesPageProps {
  searchParams: Promise<{ c?: string | string[] }>;
}

export default async function MessagesPage({ searchParams }: MessagesPageProps) {
  const [active, params] = await Promise.all([
    requirePageSession('/messages'),
    searchParams,
  ]);

  const rawSelected = Array.isArray(params.c) ? params.c[0] : params.c;
  const parsedSelected = rawSelected ? uuidSchema.safeParse(rawSelected) : null;
  const requestedConversationId = parsedSelected?.success ? parsedSelected.data : null;

  const db = getDb();
  const viewerId = active.user.id;

  const [inbox, unreadNotificationsCount] = await Promise.all([
    listConversations({ db }, viewerId, { limit: 20 }),
    getServerUnreadNotificationsCount(db, viewerId),
  ]);

  let initialConversations: ConversationSummaryDto[] = inbox.items;
  let initialSelectedConversationId: string | null = null;
  let initialSelectedMessages: MessageDto[] = [];
  let initialSelectedMessagesCursor: string | null = null;

  if (requestedConversationId) {
    const inInbox = inbox.items.find((conv) => conv.id === requestedConversationId);
    let selectedConv: ConversationSummaryDto | null = inInbox ?? null;

    if (!selectedConv) {
      try {
        selectedConv = await getConversationDetail({ db }, requestedConversationId, viewerId);
        initialConversations = [selectedConv, ...initialConversations];
      } catch {
        selectedConv = null;
      }
    }

    if (selectedConv) {
      initialSelectedConversationId = selectedConv.id;
      const history = await listConversationMessages({ db }, selectedConv.id, viewerId, {
        limit: 30,
      });
      initialSelectedMessages = history.items;
      initialSelectedMessagesCursor = history.nextCursor;
    }
  }

  const shellUser = {
    id: active.user.id,
    name: active.user.name,
    username: active.user.username,
    image: active.user.image,
    themePreference: active.user.themePreference,
  };

  return (
    <AppShell
      user={shellUser}
      unreadMessagesCount={inbox.totalUnreadMessages}
      unreadNotificationsCount={unreadNotificationsCount}
      layoutVariant="messenger"
      initialMobileThreadOpen={Boolean(initialSelectedConversationId)}
      realtimeUrl={process.env.NEXT_PUBLIC_REALTIME_URL ?? null}
    >
      <MessengerView
        currentUser={{
          id: active.user.id,
          name: active.user.name,
          username: active.user.username,
          image: active.user.image,
        }}
        initialConversations={initialConversations}
        initialNextCursor={inbox.nextCursor}
        initialTotalUnread={inbox.totalUnreadMessages}
        initialSelectedConversationId={initialSelectedConversationId}
        initialSelectedMessages={initialSelectedMessages}
        initialSelectedMessagesCursor={initialSelectedMessagesCursor}
      />
    </AppShell>
  );
}
