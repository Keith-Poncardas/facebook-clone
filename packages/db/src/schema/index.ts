import { accounts, sessions, users, verifications } from './auth.js';
import { commentLikes, comments } from './comments.js';
import * as enums from './enums.js';
import { conversationParticipants, conversations, messages } from './messaging.js';
import { notifications } from './notifications.js';
import { mediaAssets, postLikes, posts } from './posts.js';
import * as relationsSchema from './relations.js';
import { follows, friendships } from './social.js';
import { stories, storyReactions, storyViews } from './stories.js';

export * from './auth.js';
export * from './comments.js';
export * from './enums.js';
export * from './messaging.js';
export * from './notifications.js';
export * from './posts.js';
export * from './relations.js';
export * from './social.js';
export * from './stories.js';

/**
 * Pure Drizzle schema map (tables, enums, and relations only) passed to drizzle().
 */
export const schema = {
  ...enums,
  users,
  sessions,
  accounts,
  verifications,
  mediaAssets,
  posts,
  postLikes,
  stories,
  storyReactions,
  storyViews,
  comments,
  commentLikes,
  friendships,
  follows,
  conversations,
  conversationParticipants,
  messages,
  notifications,
  ...relationsSchema,
};

export type DbSchema = typeof schema;

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type Verification = typeof verifications.$inferSelect;
export type NewVerification = typeof verifications.$inferInsert;
export type MediaAsset = typeof mediaAssets.$inferSelect;
export type NewMediaAsset = typeof mediaAssets.$inferInsert;
export type Post = typeof posts.$inferSelect;
export type NewPost = typeof posts.$inferInsert;
export type PostLike = typeof postLikes.$inferSelect;
export type Story = typeof stories.$inferSelect;
export type NewStory = typeof stories.$inferInsert;
export type StoryReaction = typeof storyReactions.$inferSelect;
export type NewStoryReaction = typeof storyReactions.$inferInsert;
export type StoryView = typeof storyViews.$inferSelect;
export type NewStoryView = typeof storyViews.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
export type CommentLike = typeof commentLikes.$inferSelect;
export type Friendship = typeof friendships.$inferSelect;
export type NewFriendship = typeof friendships.$inferInsert;
export type Follow = typeof follows.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type NewConversation = typeof conversations.$inferInsert;
export type ConversationParticipant = typeof conversationParticipants.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
