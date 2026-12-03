import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { posts } from './posts.js';

export const comments = pgTable(
  'comments',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
    parentCommentId: uuid('parent_comment_id').references((): AnyPgColumn => comments.id, {
      onDelete: 'cascade',
    }),
    rootCommentId: uuid('root_comment_id').references((): AnyPgColumn => comments.id, {
      onDelete: 'cascade',
    }),
    depth: smallint('depth').notNull().default(1),
    content: text('content'),
    repliesDisabled: boolean('replies_disabled').notNull().default(false),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('comments_depth_range_check', sql`${table.depth} BETWEEN 1 AND 3`),
    check(
      'comments_depth_hierarchy_check',
      sql`(${table.depth} = 1 AND ${table.parentCommentId} IS NULL AND ${table.rootCommentId} IS NULL) OR (${table.depth} > 1 AND ${table.parentCommentId} IS NOT NULL AND ${table.rootCommentId} IS NOT NULL)`,
    ),
    check(
      'comments_content_length_check',
      sql`${table.content} IS NULL OR char_length(${table.content}) <= 2000`,
    ),
    check(
      'comments_soft_delete_check',
      sql`(${table.deletedAt} IS NULL AND ${table.content} IS NOT NULL AND ${table.authorId} IS NOT NULL) OR (${table.deletedAt} IS NOT NULL AND ${table.content} IS NULL)`,
    ),
    index('comments_post_depth_created_idx').on(
      table.postId,
      table.depth,
      table.createdAt.asc(),
      table.id.asc(),
    ),
    index('comments_root_created_idx')
      .on(table.rootCommentId, table.createdAt.asc(), table.id.asc())
      .where(sql`${table.rootCommentId} IS NOT NULL`),
    index('comments_parent_id_idx')
      .on(table.parentCommentId)
      .where(sql`${table.parentCommentId} IS NOT NULL`),
    index('comments_author_id_idx')
      .on(table.authorId)
      .where(sql`${table.authorId} IS NOT NULL`),
  ],
);

export const commentLikes = pgTable(
  'comment_likes',
  {
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.commentId, table.userId] })],
);
