import { and, conversationParticipants, type Database, eq } from '@repo/db';

export type ConversationMembershipVerifier = (
  userId: string,
  conversationId: string,
) => Promise<boolean>;

/**
 * Read-only primary-key lookup against `conversation_participants (conversation_id, user_id)`
 * verifying that a Socket.IO client is authorized to join `conv:<conversationId>`.
 */
export function createDbMembershipVerifier(db: Database): ConversationMembershipVerifier {
  return async (userId: string, conversationId: string): Promise<boolean> => {
    const rows = await db
      .select({ conversationId: conversationParticipants.conversationId })
      .from(conversationParticipants)
      .where(
        and(
          eq(conversationParticipants.conversationId, conversationId),
          eq(conversationParticipants.userId, userId),
        ),
      )
      .limit(1);

    return rows.length > 0;
  };
}
