import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { friendshipStatusEnum } from './enums.js';

export const friendships = pgTable(
  'friendships',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    userLowId: uuid('user_low_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    userHighId: uuid('user_high_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: friendshipStatusEnum('status').notNull().default('PENDING'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('friendships_canonical_pair_check', sql`${table.userLowId} < ${table.userHighId}`),
    check(
      'friendships_requester_member_check',
      sql`${table.requesterId} IN (${table.userLowId}, ${table.userHighId})`,
    ),
    uniqueIndex('friendships_pair_uidx').on(table.userLowId, table.userHighId),
    index('friendships_low_status_idx').on(table.userLowId, table.status),
    index('friendships_high_status_idx').on(table.userHighId, table.status),
    index('friendships_requester_status_idx').on(table.requesterId, table.status),
  ],
);

export const follows = pgTable(
  'follows',
  {
    followerId: uuid('follower_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    followingId: uuid('following_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.followerId, table.followingId] }),
    check('follows_no_self_follow_check', sql`${table.followerId} <> ${table.followingId}`),
    index('follows_following_created_idx').on(table.followingId, table.createdAt.desc()),
  ],
);
