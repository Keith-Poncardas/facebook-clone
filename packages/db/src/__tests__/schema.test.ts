import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  accounts,
  commentLikes,
  comments,
  conversationParticipants,
  conversations,
  conversationTypeEnum,
  DB_PACKAGE_READY,
  follows,
  friendships,
  friendshipStatusEnum,
  mediaAssets,
  mediaPurposeEnum,
  messages,
  notifications,
  notificationTypeEnum,
  participantRoleEnum,
  postLikes,
  posts,
  postVisibilityEnum,
  PUBLIC_USER_COLUMNS,
  sessions,
  stories,
  storyBackgroundEnum,
  storyReactions,
  storyTypeEnum,
  storyViews,
  storyVisibilityEnum,
  themePreferenceEnum,
  users,
  verifications,
} from '../index.js';

describe('@repo/db schema exports', () => {
  it('exports all 18 canonical PostgreSQL tables matching docs/database/architecture.md', () => {
    const tableNames = [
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
    ].map((table) => getTableName(table));

    expect(tableNames).toEqual([
      'users',
      'sessions',
      'accounts',
      'verifications',
      'media_assets',
      'posts',
      'post_likes',
      'stories',
      'story_reactions',
      'story_views',
      'comments',
      'comment_likes',
      'friendships',
      'follows',
      'conversations',
      'conversation_participants',
      'messages',
      'notifications',
    ]);
    expect(DB_PACKAGE_READY).toBe(true);
  });

  it('exports all 10 PostgreSQL enums with exact allowed values', () => {
    expect(themePreferenceEnum.enumValues).toEqual(['system', 'light', 'dark']);
    expect(mediaPurposeEnum.enumValues).toEqual(['POST_IMAGE', 'AVATAR', 'STORY_IMAGE']);
    expect(postVisibilityEnum.enumValues).toEqual(['PUBLIC', 'FRIENDS', 'ONLY_ME']);
    expect(storyTypeEnum.enumValues).toEqual(['IMAGE', 'TEXT']);
    expect(storyVisibilityEnum.enumValues).toEqual(['PUBLIC', 'PRIVATE']);
    expect(storyBackgroundEnum.enumValues).toEqual([
      'OCEAN_BLUE',
      'SUNSET_CORAL',
      'MIDNIGHT_SLATE',
    ]);
    expect(friendshipStatusEnum.enumValues).toEqual(['PENDING', 'ACCEPTED']);
    expect(conversationTypeEnum.enumValues).toEqual(['DIRECT', 'GROUP']);
    expect(participantRoleEnum.enumValues).toEqual(['MEMBER', 'ADMIN']);
    expect(notificationTypeEnum.enumValues).toEqual([
      'POST_LIKE',
      'POST_COMMENT',
      'COMMENT_REPLY',
      'COMMENT_LIKE',
      'POST_SHARE',
      'FRIEND_REQUEST',
      'FRIEND_ACCEPT',
      'NEW_FOLLOWER',
      'STORY_HEART',
      'STORY_REPLY',
    ]);
  });

  it('PUBLIC_USER_COLUMNS exposes only safe public profile columns and excludes private fields', () => {
    const keys = Object.keys(PUBLIC_USER_COLUMNS).sort();
    expect(keys).toEqual(['bio', 'createdAt', 'id', 'image', 'name', 'username']);
    expect(keys).not.toContain('email');
    expect(keys).not.toContain('emailVerified');
    expect(keys).not.toContain('avatarAssetId');
    expect(keys).not.toContain('themePreference');
  });
});
