import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  index,
  pgTable,
  primaryKey,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { generateUuidV7 } from '../uuid.js';
import { users } from './auth.js';
import { storyBackgroundEnum, storyTypeEnum, storyVisibilityEnum } from './enums.js';
import { mediaAssets } from './posts.js';

export const stories = pgTable(
  'stories',
  {
    id: uuid('id').primaryKey().$defaultFn(generateUuidV7),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: storyTypeEnum('type').notNull(),
    visibility: storyVisibilityEnum('visibility').notNull().default('PUBLIC'),
    mediaAssetId: uuid('media_asset_id').references((): AnyPgColumn => mediaAssets.id, {
      onDelete: 'cascade',
    }),
    textContent: varchar('text_content', { length: 280 }),
    backgroundStyle: storyBackgroundEnum('background_style'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'stories_type_fields_check',
      sql`(${table.type} = 'IMAGE' AND ${table.mediaAssetId} IS NOT NULL AND ${table.textContent} IS NULL AND ${table.backgroundStyle} IS NULL) OR (${table.type} = 'TEXT' AND ${table.mediaAssetId} IS NULL AND ${table.textContent} IS NOT NULL AND char_length(btrim(${table.textContent})) BETWEEN 1 AND 280 AND ${table.backgroundStyle} IS NOT NULL)`,
    ),
    check('stories_expires_after_created_check', sql`${table.expiresAt} > ${table.createdAt}`),
    uniqueIndex('stories_media_asset_uidx')
      .on(table.mediaAssetId)
      .where(sql`${table.mediaAssetId} IS NOT NULL`),
    index('stories_author_expires_created_idx').on(
      table.authorId,
      table.expiresAt.desc(),
      table.createdAt.asc(),
    ),
    index('stories_expires_vis_author_idx').on(
      table.expiresAt.desc(),
      table.visibility,
      table.authorId,
    ),
  ],
);

export const storyReactions = pgTable(
  'story_reactions',
  {
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.storyId, table.userId] }),
    index('story_reactions_user_created_idx').on(table.userId, table.createdAt.desc()),
  ],
);

export const storyViews = pgTable(
  'story_views',
  {
    storyId: uuid('story_id')
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    viewerId: uuid('viewer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    viewedAt: timestamp('viewed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.storyId, table.viewerId] }),
    index('story_views_viewer_story_idx').on(table.viewerId, table.storyId),
  ],
);
