import { LIMITS } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  type StoryAuthorDto,
  type StoryFeedResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
} from '@/lib/story-types';
import { uploadStoryImage, validateStoryImageFileClient } from '@/lib/upload-client';
import {
  applyStoryCreatedToFeed,
  applyStoryDeletedToFeed,
  applyStoryViewedToFeed,
  getInitialStoryIndex,
  getStoryBackgroundPreset,
  getStoryPreviewItem,
} from '../story-preset-utils';

function makeAuthor(id: string, username: string, name: string): StoryAuthorDto {
  return { id, username, name, image: null };
}

function makeStory(overrides: Partial<StoryItemDto> & { id: string; authorId: string }): StoryItemDto {
  return {
    type: 'TEXT',
    visibility: 'PUBLIC',
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    textContent: 'Hello story',
    backgroundStyle: 'OCEAN_BLUE',
    createdAt: '2026-12-04T01:00:00.000Z',
    expiresAt: '2026-12-05T01:00:00.000Z',
    hasViewed: false,
    heartCount: 0,
    viewerHasHearted: false,
    viewCount: null,
    ...overrides,
  };
}

describe('validateStoryImageFileClient & uploadStoryImage', () => {
  it('accepts JPEG, PNG, and WebP up to 4 MB and strictly rejects GIF or oversized files', () => {
    const jpeg = new File([new Uint8Array(1024)], 'photo.jpg', { type: 'image/jpeg' });
    const png = new File([new Uint8Array(1024)], 'photo.png', { type: 'image/png' });
    const webp = new File([new Uint8Array(1024)], 'photo.webp', { type: 'image/webp' });
    const gif = new File([new Uint8Array(1024)], 'animated.gif', { type: 'image/gif' });
    const empty = new File([], 'empty.jpg', { type: 'image/jpeg' });
    const oversized = new File([new Uint8Array(LIMITS.STORY_IMAGE_MAX_BYTES + 1)], 'huge.png', {
      type: 'image/png',
    });

    expect(validateStoryImageFileClient(jpeg)).toBeNull();
    expect(validateStoryImageFileClient(png)).toBeNull();
    expect(validateStoryImageFileClient(webp)).toBeNull();
    expect(validateStoryImageFileClient(gif)).toContain('GIFs are not supported');
    expect(validateStoryImageFileClient(empty)).toContain('empty');
    expect(validateStoryImageFileClient(oversized)).toContain('4 MB');
  });

  it('uploads valid story images with purpose STORY_IMAGE and rejects GIF without calling fetch', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          asset: {
            id: '01950000-0000-7000-8000-000000000999',
            secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/story.jpg',
            mimeType: 'image/jpeg',
            width: 1080,
            height: 1920,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const gif = new File([new Uint8Array(256)], 'clip.gif', { type: 'image/gif' });
    await expect(uploadStoryImage(gif, mockFetch as unknown as typeof fetch)).rejects.toThrow(
      /GIFs are not supported/,
    );
    expect(mockFetch).not.toHaveBeenCalled();

    const jpeg = new File([new Uint8Array(512)], 'sunset.jpg', { type: 'image/jpeg' });
    const uploaded = await uploadStoryImage(jpeg, mockFetch as unknown as typeof fetch);
    expect(uploaded.id).toBe('01950000-0000-7000-8000-000000000999');
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const firstCall = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(firstCall[0]).toBe('/api/uploads');
    const body = firstCall[1].body as FormData;
    expect(body.get('purpose')).toBe('STORY_IMAGE');
    expect(body.get('file')).toBeInstanceOf(File);
  });
});

describe('story-preset-utils helpers and optimistic feed reducers', () => {
  const me = makeAuthor('u-me', 'me_user', 'Me User');
  const alice = makeAuthor('u-alice', 'alice', 'Alice');
  const bob = makeAuthor('u-bob', 'bob', 'Bob');

  it('resolves all 3 presets and picks first unseen preview & initial slide index', () => {
    expect(getStoryBackgroundPreset('OCEAN_BLUE').label).toBe('Ocean Blue');
    expect(getStoryBackgroundPreset('SUNSET_CORAL').label).toBe('Sunset Coral');
    expect(getStoryBackgroundPreset('MIDNIGHT_SLATE').label).toBe('Midnight Slate');
    expect(getStoryBackgroundPreset(null).id).toBe('OCEAN_BLUE');

    const group: StoryGroupDto = {
      author: alice,
      isOwn: false,
      hasUnseen: true,
      latestStoryCreatedAt: '2026-12-04T02:00:00.000Z',
      stories: [
        makeStory({ id: 's-1', authorId: alice.id, hasViewed: true, createdAt: '2026-12-04T01:00:00.000Z' }),
        makeStory({ id: 's-2', authorId: alice.id, hasViewed: false, createdAt: '2026-12-04T02:00:00.000Z' }),
      ],
    };

    expect(getStoryPreviewItem(group)?.id).toBe('s-2');
    expect(getInitialStoryIndex(group)).toBe(1);
    expect(getInitialStoryIndex(group, 's-1')).toBe(0);
  });

  it('applies story create, view (re-sorting unseen before seen), and delete transitions', () => {
    const aliceStory = makeStory({
      id: 's-alice-1',
      authorId: alice.id,
      hasViewed: false,
      createdAt: '2026-12-04T03:00:00.000Z',
    });
    const bobStory = makeStory({
      id: 's-bob-1',
      authorId: bob.id,
      hasViewed: false,
      createdAt: '2026-12-04T02:00:00.000Z',
    });

    const initial: StoryFeedResponseDto = {
      ownGroup: null,
      groups: [
        {
          author: alice,
          isOwn: false,
          hasUnseen: true,
          latestStoryCreatedAt: aliceStory.createdAt,
          stories: [aliceStory],
        },
        {
          author: bob,
          isOwn: false,
          hasUnseen: true,
          latestStoryCreatedAt: bobStory.createdAt,
          stories: [bobStory],
        },
      ],
      ownActiveCount: 0,
      maxActiveStories: 3,
    };

    // Create own story -> creates ownGroup and increments count
    const myStory = makeStory({ id: 's-me-1', authorId: me.id, viewCount: 0 });
    const afterCreate = applyStoryCreatedToFeed(initial, me, myStory, 1);
    expect(afterCreate.ownGroup?.stories).toHaveLength(1);
    expect(afterCreate.ownActiveCount).toBe(1);

    // Viewing Alice's only story marks Alice seen and moves unseen Bob ahead of Alice
    const afterView = applyStoryViewedToFeed(afterCreate, aliceStory.id, alice.id);
    expect(afterView.groups[0]?.author.id).toBe(bob.id);
    expect(afterView.groups[1]?.author.id).toBe(alice.id);
    expect(afterView.groups[1]?.hasUnseen).toBe(false);

    // Deleting own last story removes ownGroup and resets ownActiveCount to 0
    const afterDelete = applyStoryDeletedToFeed(afterView, myStory.id, me.id, 0);
    expect(afterDelete.ownGroup).toBeNull();
    expect(afterDelete.ownActiveCount).toBe(0);
  });
});
