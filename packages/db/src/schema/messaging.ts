import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { conversationTypeEnum, participantRoleEnum } from './enums.js';
import { stories } from './stories.js';

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    type: conversationTypeEnum('type').notNull(),
    directPairKey: varchar('direct_pair_key', { length: 73 }),
    name: varchar('name', { length: 100 }),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'conversations_type_fields_check',
      sql`(${table.type} = 'DIRECT' AND ${table.directPairKey} IS NOT NULL AND ${table.name} IS NULL) OR (${table.type} = 'GROUP' AND ${table.directPairKey} IS NULL AND ${table.name} IS NOT NULL)`,
    ),
    uniqueIndex('conversations_direct_pair_uidx')
      .on(table.directPairKey)
      .where(sql`${table.directPairKey} IS NOT NULL`),
    index('conversations_last_message_at_idx').on(sql`${table.lastMessageAt} DESC NULLS LAST`),
  ],
);

export const conversationParticipants = pgTable(
  'conversation_participants',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: participantRoleEnum('role').notNull().default('MEMBER'),
    lastReadAt: timestamp('last_read_at', { withTimezone: true }).notNull().defaultNow(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.userId] }),
    index('conv_participants_user_conv_idx').on(table.userId, table.conversationId),
    index('conv_participants_conv_joined_idx').on(table.conversationId, table.joinedAt.asc()),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id').references(() => users.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    hasStorySnapshot: boolean('has_story_snapshot').notNull().default(false),
    storyId: uuid('story_id').references(() => stories.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('messages_body_length_check', sql`char_length(${table.body}) BETWEEN 1 AND 2000`),
    check(
      'messages_story_snapshot_check',
      sql`${table.storyId} IS NULL OR ${table.hasStorySnapshot} = true`,
    ),
    index('messages_conv_created_id_idx').on(
      table.conversationId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('messages_sender_id_idx')
      .on(table.senderId)
      .where(sql`${table.senderId} IS NOT NULL`),
    index('messages_story_id_idx')
      .on(table.storyId)
      .where(sql`${table.storyId} IS NOT NULL`),
  ],
);
