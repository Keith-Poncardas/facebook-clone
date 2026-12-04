import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { mediaPurposeEnum, postVisibilityEnum } from './enums.js';
import { stories } from './stories.js';

export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content'),
    visibility: postVisibilityEnum('visibility').notNull().default('PUBLIC'),
    isShare: boolean('is_share').notNull().default(false),
    sharedPostId: uuid('shared_post_id').references((): AnyPgColumn => posts.id, {
      onDelete: 'set null',
    }),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'posts_content_length_check',
      sql`${table.content} IS NULL OR char_length(${table.content}) <= 5000`,
    ),
    check('posts_share_flag_check', sql`${table.sharedPostId} IS NULL OR ${table.isShare} = true`),
    check(
      'posts_no_self_share_check',
      sql`${table.sharedPostId} IS NULL OR ${table.sharedPostId} <> ${table.id}`,
    ),
    index('posts_author_created_id_idx').on(
      table.authorId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('posts_author_vis_created_id_idx').on(
      table.authorId,
      table.visibility,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index('posts_public_updated_at_idx')
      .on(table.updatedAt.desc())
      .where(sql`${table.visibility} = 'PUBLIC'`),
    index('posts_public_content_trgm_idx')
      .using('gin', sql`${table.content} gin_trgm_ops`)
      .where(sql`${table.visibility} = 'PUBLIC'`),
    index('posts_shared_post_id_idx')
      .on(table.sharedPostId)
      .where(sql`${table.sharedPostId} IS NOT NULL`),
  ],
);

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: mediaPurposeEnum('purpose').notNull(),
    attachedPostId: uuid('attached_post_id').references(() => posts.id, {
      onDelete: 'cascade',
    }),
    attachedStoryId: uuid('attached_story_id').references((): AnyPgColumn => stories.id, {
      onDelete: 'set null',
    }),
    displayOrder: smallint('display_order'),
    cloudinaryPublicId: varchar('cloudinary_public_id', { length: 255 }).notNull().unique(),
    secureUrl: text('secure_url').notNull(),
    mimeType: varchar('mime_type', { length: 50 }).notNull(),
    byteSize: integer('byte_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'media_assets_byte_size_check',
      sql`${table.byteSize} > 0 AND ((${table.purpose} IN ('POST_IMAGE', 'STORY_IMAGE') AND ${table.byteSize} <= 4194304) OR (${table.purpose} = 'AVATAR' AND ${table.byteSize} <= 2097152))`,
    ),
    check(
      'media_assets_single_owner_attach_check',
      sql`NOT (${table.attachedPostId} IS NOT NULL AND ${table.attachedStoryId} IS NOT NULL)`,
    ),
    check(
      'media_assets_attachment_check',
      sql`((${table.attachedPostId} IS NULL AND ${table.displayOrder} IS NULL) OR (${table.attachedPostId} IS NOT NULL AND ${table.purpose} = 'POST_IMAGE' AND ${table.displayOrder} BETWEEN 0 AND 3)) AND (${table.attachedStoryId} IS NULL OR ${table.purpose} = 'STORY_IMAGE')`,
    ),
    uniqueIndex('media_assets_post_order_uidx')
      .on(table.attachedPostId, table.displayOrder)
      .where(sql`${table.attachedPostId} IS NOT NULL`),
    uniqueIndex('media_assets_story_uidx')
      .on(table.attachedStoryId)
      .where(sql`${table.attachedStoryId} IS NOT NULL`),
    index('media_assets_owner_created_idx').on(table.ownerId, table.createdAt.desc()),
  ],
);

export const postLikes = pgTable(
  'post_likes',
  {
    postId: uuid('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.userId] }),
    index('post_likes_user_created_idx').on(table.userId, table.createdAt.desc()),
  ],
);
