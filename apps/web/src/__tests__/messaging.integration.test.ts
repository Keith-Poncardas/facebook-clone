import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  conversationParticipants,
  conversations,
  createDb,
  eq,
  generateUuidV7,
  inArray,
  migrateDb,
  notifications,
  users,
} from '@repo/db';
import {
  AppError,
  LIMITS,
  REDIS_CHANNELS,
  type RealtimeConversationReadEvent,
  type RealtimeEvictEvent,
  type RealtimeMessageEvent,
} from '@repo/shared';
import {
  closeRedisClients,
  createRedisClient,
  createRedisSubscriber,
  publishRealtimeEvent,
  subscribeRealtimeEvent,
} from '@repo/shared/server';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addGroupMembers,
  createGroupConversation,
  createOrGetDirectConversation,
  getConversationDetail,
  getUnreadMessagesCount,
  leaveGroupConversation,
  listConversationMessages,
  listConversations,
  markConversationRead,
  removeGroupMember,
  renameGroupConversation,
  sendConversationMessage,
} from '@/lib/messaging';
import { DELETED_USER_DISPLAY_NAME } from '@/lib/messaging-types';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be set for P5-S2 integration tests.');
}

const parsedDbUrl = new URL(TEST_DATABASE_URL);
const dbName = parsedDbUrl.pathname.replace(/^\//, '');
if (!dbName.endsWith('_test')) {
  throw new Error(`Refusing to run destructive integration tests against non-test DB "${dbName}".`);
}

if (!TEST_REDIS_URL) {
  throw new Error('TEST_REDIS_URL must be set for P5-S2 integration tests.');
}

const runId = randomUUID().slice(0, 8);

const { db, close: closeDb } = createDb({ connectionUrl: TEST_DATABASE_URL });
const redisPub = createRedisClient({ url: TEST_REDIS_URL, lazyConnect: true });
const redisSub = createRedisSubscriber({ url: TEST_REDIS_URL, lazyConnect: true });

const createdUserIds: string[] = [];
const createdConversationIds: string[] = [];

async function seedUser(suffix: string, displayName?: string) {
  const id = generateUuidV7();
  const username = `p5s2_${runId}_${suffix}`.slice(0, 30);
  const name = displayName ?? `User ${suffix}`;
  await db.insert(users).values({
    id,
    name,
    email: `${username}@private-test.example.com`,
    username,
    bio: null,
  });
  createdUserIds.push(id);
  return { id, name, username, image: null as string | null };
}

function createDeps() {
  return {
    db,
    publishMessage: async (payload: RealtimeMessageEvent) => {
      await publishRealtimeEvent(redisPub, REDIS_CHANNELS.MESSAGE, payload);
      return true;
    },
    publishRead: async (payload: RealtimeConversationReadEvent) => {
      await publishRealtimeEvent(redisPub, REDIS_CHANNELS.READ, payload);
      return true;
    },
    publishEvict: async (payload: RealtimeEvictEvent) => {
      await publishRealtimeEvent(redisPub, REDIS_CHANNELS.CONTROL_EVICT, payload);
      return true;
    },
  };
}

beforeAll(async () => {
  await migrateDb({ connectionUrl: TEST_DATABASE_URL });
  await Promise.all([redisPub.connect(), redisSub.connect()]);
});

afterAll(async () => {
  if (createdConversationIds.length > 0) {
    await db
      .delete(conversations)
      .where(inArray(conversations.id, createdConversationIds))
      .catch(() => undefined);
  }
  if (createdUserIds.length > 0) {
    await db
      .delete(users)
      .where(inArray(users.id, createdUserIds))
      .catch(() => undefined);
  }
  await closeRedisClients();
  await closeDb();
});

describe('Direct & Group Messaging integration (P5-S2)', () => {
  it('deduplicates concurrent 1-on-1 DM creation, blocks self-DM, delivers Redis Pub/Sub events, tracks unread counts, and creates zero bell notifications', async () => {
    const alice = await seedUser('dm_a', 'Alice DM');
    const bob = await seedUser('dm_b', 'Bob DM');
    const eve = await seedUser('dm_eve', 'Eve Outsider');
    const deps = createDeps();

    // Self-DM rejected with 400
    await expect(createOrGetDirectConversation(deps, alice.id, alice.id)).rejects.toMatchObject({
      statusCode: 400,
    });

    // Nonexistent recipient rejected with 404
    await expect(
      createOrGetDirectConversation(deps, alice.id, generateUuidV7()),
    ).rejects.toMatchObject({ statusCode: 404 });

    // Concurrent DM creation from both sides resolves to one canonical conversation
    const [resA, resB] = await Promise.all([
      createOrGetDirectConversation(deps, alice.id, bob.id),
      createOrGetDirectConversation(deps, bob.id, alice.id),
    ]);
    expect(resA.conversation.id).toBe(resB.conversation.id);
    const dmId = resA.conversation.id;
    createdConversationIds.push(dmId);

    // Non-participant Eve is blocked (403) across detail, history, send, and read
    await expect(getConversationDetail(deps, dmId, eve.id)).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(listConversationMessages(deps, dmId, eve.id)).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(
      sendConversationMessage(deps, dmId, eve, { body: 'Intruder message' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(markConversationRead(deps, dmId, eve.id)).rejects.toMatchObject({
      statusCode: 403,
    });

    // Listen on live Redis Pub/Sub for rt:events:message
    const receivedEvents: RealtimeMessageEvent[] = [];
    const unsubscribe = await subscribeRealtimeEvent(
      redisSub,
      REDIS_CHANNELS.MESSAGE,
      (payload) => {
        if (payload.conversationId === dmId) {
          receivedEvents.push(payload);
        }
      },
    );

    try {
      // Wait slightly so message createdAt is strictly greater than Bob's initial lastReadAt
      await new Promise((r) => setTimeout(r, 25));
      const msg1 = await sendConversationMessage(deps, dmId, alice, { body: 'Hello Bob!' });
      await new Promise((r) => setTimeout(r, 15));
      const msg2 = await sendConversationMessage(deps, dmId, alice, { body: 'How are you?' });

      // Wait briefly for live Redis Pub/Sub delivery
      await new Promise((r) => setTimeout(r, 150));
      expect(receivedEvents.map((e) => e.message.id)).toEqual([msg1.id, msg2.id]);
      expect(receivedEvents[0]?.recipientUserIds.sort()).toEqual([alice.id, bob.id].sort());

      // Bob sees 2 unread messages; Alice sees 0
      expect(await getUnreadMessagesCount(db, bob.id)).toBe(2);
      expect(await getUnreadMessagesCount(db, alice.id)).toBe(0);

      // Cursor-paginated message history returns zero duplicates or skips
      const page1 = await listConversationMessages(deps, dmId, bob.id, { limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]?.id).toBe(msg2.id);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await listConversationMessages(deps, dmId, bob.id, {
        limit: 1,
        cursor: page1.nextCursor!,
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).toBe(msg1.id);
      expect(page2.nextCursor).toBeNull();

      // Mark read clears Bob's unread count and publishes rt:events:read for live seen avatars
      const readEvents: RealtimeConversationReadEvent[] = [];
      const unsubscribeRead = await subscribeRealtimeEvent(
        redisSub,
        REDIS_CHANNELS.READ,
        (payload) => {
          if (payload.conversationId === dmId) {
            readEvents.push(payload);
          }
        },
      );
      try {
        const readRes = await markConversationRead(deps, dmId, bob.id);
        expect(readRes.totalUnreadMessages).toBe(0);
        expect(await getUnreadMessagesCount(db, bob.id)).toBe(0);

        await new Promise((r) => setTimeout(r, 120));
        expect(readEvents).toContainEqual({
          conversationId: dmId,
          userId: bob.id,
          lastReadAt: readRes.lastReadAt,
        });
      } finally {
        await unsubscribeRead();
      }

      // Zero bell notifications created for chat messages
      const bobNotifs = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.recipientId, bob.id));
      expect(bobNotifs).toHaveLength(0);
    } finally {
      await unsubscribe();
    }
  });

  it('enforces group ADMIN controls, immediate rt:control:evict on kick/leave, sole-admin auto-transfer, and empty-group deletion', async () => {
    const admin = await seedUser('grp_adm', 'Admin One');
    const oldestMember = await seedUser('grp_m1', 'Oldest Member');
    const newerMember = await seedUser('grp_m2', 'Newer Member');
    const kickedMember = await seedUser('grp_m3', 'Kicked Member');
    const deps = createDeps();

    const group = await createGroupConversation(deps, admin.id, {
      name: 'Launch Squad',
      memberIds: [oldestMember.id],
    });
    createdConversationIds.push(group.id);
    expect(group.myRole).toBe('ADMIN');
    expect(group.participantCount).toBe(2);

    // Non-admin member cannot rename, add, or remove members (403)
    await expect(
      renameGroupConversation(deps, group.id, oldestMember.id, { name: 'Hijacked' }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      addGroupMembers(deps, group.id, oldestMember.id, { memberIds: [newerMember.id] }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      removeGroupMember(deps, group.id, oldestMember.id, admin.id),
    ).rejects.toMatchObject({ statusCode: 403 });

    // Admin renames group & adds newerMember and kickedMember later (ensuring strictly greater joined_at)
    const renamed = await renameGroupConversation(deps, group.id, admin.id, {
      name: 'Launch Squad v2',
    });
    expect(renamed.name).toBe('Launch Squad v2');

    await new Promise((r) => setTimeout(r, 20));
    const added = await addGroupMembers(deps, group.id, admin.id, {
      memberIds: [newerMember.id, kickedMember.id],
    });
    expect(added.addedUserIds.sort()).toEqual([newerMember.id, kickedMember.id].sort());
    expect(added.conversation.participantCount).toBe(4);

    // Subscribe to live Redis rt:control:evict
    const evictEvents: RealtimeEvictEvent[] = [];
    const unsubscribeEvict = await subscribeRealtimeEvent(
      redisSub,
      REDIS_CHANNELS.CONTROL_EVICT,
      (payload) => {
        if (payload.conversationId === group.id) {
          evictEvents.push(payload);
        }
      },
    );

    try {
      // Admin kicks kickedMember -> publishes rt:control:evict (removed) and denies further access (403)
      await removeGroupMember(deps, group.id, admin.id, kickedMember.id);
      await new Promise((r) => setTimeout(r, 120));
      expect(evictEvents).toContainEqual({
        userId: kickedMember.id,
        conversationId: group.id,
        reason: 'removed',
      });
      await expect(
        sendConversationMessage(deps, group.id, kickedMember, { body: 'Am I still in?' }),
      ).rejects.toMatchObject({ statusCode: 403 });

      // Sole admin leaves -> oldest remaining member (oldestMember) auto-promoted to ADMIN + evict published
      const adminLeave = await leaveGroupConversation(deps, group.id, admin.id);
      expect(adminLeave.groupDeleted).toBe(false);
      expect(adminLeave.promotedAdminUserId).toBe(oldestMember.id);

      await new Promise((r) => setTimeout(r, 120));
      expect(evictEvents).toContainEqual({
        userId: admin.id,
        conversationId: group.id,
        reason: 'left',
      });

      // Verify promoted admin can now rename the group
      const renamedByPromoted = await renameGroupConversation(deps, group.id, oldestMember.id, {
        name: 'Launch Squad v3',
      });
      expect(renamedByPromoted.name).toBe('Launch Squad v3');

      // Remaining members leave -> last member leaving deletes the empty group conversation
      const leave2 = await leaveGroupConversation(deps, group.id, newerMember.id);
      expect(leave2.groupDeleted).toBe(false);
      const leaveLast = await leaveGroupConversation(deps, group.id, oldestMember.id);
      expect(leaveLast.groupDeleted).toBe(true);

      const [stillExists] = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, group.id));
      expect(stillExists).toBeUndefined();
    } finally {
      await unsubscribeEvict();
    }
  });

  it('enforces the 50-member group cap transactionally under concurrent addGroupMembers calls', async () => {
    const admin = await seedUser('cap_0', 'Cap Admin');
    const deps = createDeps();

    const batch48 = await Promise.all(
      Array.from({ length: 48 }, (_, idx) => seedUser(`cap_${idx + 1}`, `Member ${idx + 1}`)),
    );
    const candidateA = await seedUser('cap_49', 'Candidate 49');
    const candidateB = await seedUser('cap_50', 'Candidate 50');

    // Create group with 49 total members (admin + 48)
    const group = await createGroupConversation(deps, admin.id, {
      name: 'Fifty Cap Test',
      memberIds: batch48.map((u) => u.id),
    });
    createdConversationIds.push(group.id);
    expect(group.participantCount).toBe(49);

    // Concurrently attempt to add 2 distinct users when only 1 slot remains
    const results = await Promise.allSettled([
      addGroupMembers(deps, group.id, admin.id, { memberIds: [candidateA.id] }),
      addGroupMembers(deps, group.id, admin.id, { memberIds: [candidateB.id] }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AppError);
    expect(((rejected[0] as PromiseRejectedResult).reason as AppError).statusCode).toBe(409);

    const finalParticipants = await db
      .select({ userId: conversationParticipants.userId })
      .from(conversationParticipants)
      .where(eq(conversationParticipants.conversationId, group.id));
    expect(finalParticipants.length).toBe(LIMITS.GROUP_CHAT_MAX_MEMBERS);
  });

  it('renders Deleted User for anonymized messages and blocks new sends to a deleted-partner DM with 409', async () => {
    const survivor = await seedUser('del_surv', 'Survivor');
    const departing = await seedUser('del_gone', 'Departing User');
    const deps = createDeps();

    const { conversation } = await createOrGetDirectConversation(deps, survivor.id, departing.id);
    createdConversationIds.push(conversation.id);

    await sendConversationMessage(deps, conversation.id, departing, {
      body: 'Farewell message preserved',
    });

    // Delete departing user directly (simulating P2-S4 ON DELETE SET NULL on messages.sender_id & CASCADE on participants)
    await db.delete(users).where(eq(users.id, departing.id));

    const inbox = await listConversations(deps, survivor.id);
    const dmEntry = inbox.items.find((c) => c.id === conversation.id);
    expect(dmEntry).toBeDefined();
    expect(dmEntry?.displayName).toBe(DELETED_USER_DISPLAY_NAME);
    expect(dmEntry?.canSend).toBe(false);

    const history = await listConversationMessages(deps, conversation.id, survivor.id);
    expect(history.items).toHaveLength(1);
    expect(history.items[0]?.senderId).toBeNull();
    expect(history.items[0]?.senderDisplayName).toBe(DELETED_USER_DISPLAY_NAME);
    expect(history.items[0]?.body).toBe('Farewell message preserved');

    // Sending new messages to the deleted-partner DM returns 409 Conflict
    await expect(
      sendConversationMessage(deps, conversation.id, survivor, { body: 'Anyone there?' }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});
