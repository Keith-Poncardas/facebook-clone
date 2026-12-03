import { relations } from 'drizzle-orm';
import { accounts, sessions, users } from './auth.js';
import { commentLikes, comments } from './comments.js';
import { conversationParticipants, conversations, messages } from './messaging.js';
import { notifications } from './notifications.js';
import { mediaAssets, postLikes, posts } from './posts.js';
import { follows, friendships } from './social.js';
import { stories, storyReactions, storyViews } from './stories.js';

export const usersRelations = relations(users, ({ one, many }) => ({
  avatarAsset: one(mediaAssets, {
    fields: [users.avatarAssetId],
    references: [mediaAssets.id],
    relationName: 'userAvatarAsset',
  }),
  sessions: many(sessions),
  accounts: many(accounts),
  mediaAssets: many(mediaAssets, { relationName: 'mediaAssetOwner' }),
  posts: many(posts),
  postLikes: many(postLikes),
  stories: many(stories),
  storyReactions: many(storyReactions),
  storyViews: many(storyViews),
  comments: many(comments),
  commentLikes: many(commentLikes),
  friendshipsAsLow: many(friendships, { relationName: 'friendshipUserLow' }),
  friendshipsAsHigh: many(friendships, { relationName: 'friendshipUserHigh' }),
  friendshipsRequested: many(friendships, { relationName: 'friendshipRequester' }),
  following: many(follows, { relationName: 'userFollowing' }),
  followers: many(follows, { relationName: 'userFollowers' }),
  conversationsCreated: many(conversations),
  conversationParticipants: many(conversationParticipants),
  messagesSent: many(messages),
  notificationsReceived: many(notifications, { relationName: 'notificationRecipient' }),
  notificationsTriggered: many(notifications, { relationName: 'notificationActor' }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, { fields: [accounts.userId], references: [users.id] }),
}));

export const mediaAssetsRelations = relations(mediaAssets, ({ one }) => ({
  owner: one(users, {
    fields: [mediaAssets.ownerId],
    references: [users.id],
    relationName: 'mediaAssetOwner',
  }),
  attachedPost: one(posts, {
    fields: [mediaAssets.attachedPostId],
    references: [posts.id],
  }),
  attachedStory: one(stories, {
    fields: [mediaAssets.attachedStoryId],
    references: [stories.id],
    relationName: 'mediaAssetAttachedStory',
  }),
}));

export const storiesRelations = relations(stories, ({ one, many }) => ({
  author: one(users, { fields: [stories.authorId], references: [users.id] }),
  mediaAsset: one(mediaAssets, {
    fields: [stories.mediaAssetId],
    references: [mediaAssets.id],
    relationName: 'storyMediaAsset',
  }),
  reactions: many(storyReactions),
  views: many(storyViews),
  replyMessages: many(messages),
  notifications: many(notifications),
}));

export const storyReactionsRelations = relations(storyReactions, ({ one }) => ({
  story: one(stories, { fields: [storyReactions.storyId], references: [stories.id] }),
  user: one(users, { fields: [storyReactions.userId], references: [users.id] }),
}));

export const storyViewsRelations = relations(storyViews, ({ one }) => ({
  story: one(stories, { fields: [storyViews.storyId], references: [stories.id] }),
  viewer: one(users, { fields: [storyViews.viewerId], references: [users.id] }),
}));

export const postsRelations = relations(posts, ({ one, many }) => ({
  author: one(users, { fields: [posts.authorId], references: [users.id] }),
  sharedPost: one(posts, {
    fields: [posts.sharedPostId],
    references: [posts.id],
    relationName: 'postShares',
  }),
  shares: many(posts, { relationName: 'postShares' }),
  mediaAssets: many(mediaAssets),
  likes: many(postLikes),
  comments: many(comments),
  notifications: many(notifications),
}));

export const postLikesRelations = relations(postLikes, ({ one }) => ({
  post: one(posts, { fields: [postLikes.postId], references: [posts.id] }),
  user: one(users, { fields: [postLikes.userId], references: [users.id] }),
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
  post: one(posts, { fields: [comments.postId], references: [posts.id] }),
  author: one(users, { fields: [comments.authorId], references: [users.id] }),
  parentComment: one(comments, {
    fields: [comments.parentCommentId],
    references: [comments.id],
    relationName: 'commentParent',
  }),
  replies: many(comments, { relationName: 'commentParent' }),
  rootComment: one(comments, {
    fields: [comments.rootCommentId],
    references: [comments.id],
    relationName: 'commentRoot',
  }),
  threadDescendants: many(comments, { relationName: 'commentRoot' }),
  likes: many(commentLikes),
  notifications: many(notifications),
}));

export const commentLikesRelations = relations(commentLikes, ({ one }) => ({
  comment: one(comments, { fields: [commentLikes.commentId], references: [comments.id] }),
  user: one(users, { fields: [commentLikes.userId], references: [users.id] }),
}));

export const friendshipsRelations = relations(friendships, ({ one }) => ({
  userLow: one(users, {
    fields: [friendships.userLowId],
    references: [users.id],
    relationName: 'friendshipUserLow',
  }),
  userHigh: one(users, {
    fields: [friendships.userHighId],
    references: [users.id],
    relationName: 'friendshipUserHigh',
  }),
  requester: one(users, {
    fields: [friendships.requesterId],
    references: [users.id],
    relationName: 'friendshipRequester',
  }),
}));

export const followsRelations = relations(follows, ({ one }) => ({
  follower: one(users, {
    fields: [follows.followerId],
    references: [users.id],
    relationName: 'userFollowing',
  }),
  following: one(users, {
    fields: [follows.followingId],
    references: [users.id],
    relationName: 'userFollowers',
  }),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  createdBy: one(users, { fields: [conversations.createdById], references: [users.id] }),
  participants: many(conversationParticipants),
  messages: many(messages),
  notifications: many(notifications),
}));

export const conversationParticipantsRelations = relations(
  conversationParticipants,
  ({ one }) => ({
    conversation: one(conversations, {
      fields: [conversationParticipants.conversationId],
      references: [conversations.id],
    }),
    user: one(users, { fields: [conversationParticipants.userId], references: [users.id] }),
  }),
);

export const messagesRelations = relations(messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [messages.conversationId],
    references: [conversations.id],
  }),
  sender: one(users, { fields: [messages.senderId], references: [users.id] }),
  story: one(stories, { fields: [messages.storyId], references: [stories.id] }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  recipient: one(users, {
    fields: [notifications.recipientId],
    references: [users.id],
    relationName: 'notificationRecipient',
  }),
  actor: one(users, {
    fields: [notifications.actorId],
    references: [users.id],
    relationName: 'notificationActor',
  }),
  post: one(posts, { fields: [notifications.postId], references: [posts.id] }),
  comment: one(comments, { fields: [notifications.commentId], references: [comments.id] }),
  story: one(stories, { fields: [notifications.storyId], references: [stories.id] }),
  conversation: one(conversations, {
    fields: [notifications.conversationId],
    references: [conversations.id],
  }),
}));
