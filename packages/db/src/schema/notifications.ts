import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { comments } from './comments.js';
import { notificationTypeEnum } from './enums.js';
import { conversations } from './messaging.js';
import { posts } from './posts.js';
import { stories } from './stories.js';

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: notificationTypeEnum('type').notNull(),
    postId: uuid('post_id').references(() => posts.id, { onDelete: 'cascade' }),
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'cascade' }),
    storyId: uuid('story_id').references(() => stories.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'cascade',
    }),
    dedupKey: varchar('dedup_key', { length: 160 }),
    isRead: boolean('is_read').notNull().default(false),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('notifications_no_self_check', sql`${table.recipientId} <> ${table.actorId}`),
    uniqueIndex('notifications_dedup_uidx')
      .on(table.recipientId, table.actorId, table.dedupKey)
      .where(sql`${table.dedupKey} IS NOT NULL`),
    index('notifications_recipient_created_id_idx').on(
      table.recipientId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('notifications_recipient_unread_idx')
      .on(table.recipientId)
      .where(sql`${table.isRead} = false`),
  ],
);
