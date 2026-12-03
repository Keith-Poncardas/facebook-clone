// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { buildPostMetaDescription, formatPostTimestamp } from '../post-types';
import { canViewerSeePost, getAllowedPostVisibilities } from '../posts';

const AUTHOR_ID = '0195a000-0000-7000-8000-000000000010';
const FRIEND_ID = '0195a000-0000-7000-8000-000000000020';
const STRANGER_ID = '0195a000-0000-7000-8000-000000000030';

function makeFriendLookupDb(isFriend: boolean) {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => (isFriend ? [{ id: 'friendship-row' }] : [])),
        })),
      })),
    })),
  } as never;
}

describe('post visibility authorization helpers', () => {
  it('grants PUBLIC, FRIENDS, ONLY_ME to the author without hitting friendships table', async () => {
    const db = makeFriendLookupDb(false);
    const visibilities = await getAllowedPostVisibilities(db, AUTHOR_ID, AUTHOR_ID);
    expect(visibilities).toEqual(['PUBLIC', 'FRIENDS', 'ONLY_ME']);
    expect(await canViewerSeePost(db, AUTHOR_ID, { authorId: AUTHOR_ID, visibility: 'ONLY_ME' })).toBe(
      true,
    );
    expect(await canViewerSeePost(db, AUTHOR_ID, { authorId: AUTHOR_ID, visibility: 'FRIENDS' })).toBe(
      true,
    );
  });

  it('grants PUBLIC and FRIENDS (not ONLY_ME) to an accepted friend', async () => {
    const db = makeFriendLookupDb(true);
    const visibilities = await getAllowedPostVisibilities(db, FRIEND_ID, AUTHOR_ID);
    expect(visibilities).toEqual(['PUBLIC', 'FRIENDS']);
    expect(await canViewerSeePost(db, FRIEND_ID, { authorId: AUTHOR_ID, visibility: 'PUBLIC' })).toBe(
      true,
    );
    expect(await canViewerSeePost(db, FRIEND_ID, { authorId: AUTHOR_ID, visibility: 'FRIENDS' })).toBe(
      true,
    );
    expect(await canViewerSeePost(db, FRIEND_ID, { authorId: AUTHOR_ID, visibility: 'ONLY_ME' })).toBe(
      false,
    );
  });

  it('grants PUBLIC only to non-friends and unauthenticated visitors', async () => {
    const db = makeFriendLookupDb(false);
    expect(await getAllowedPostVisibilities(db, STRANGER_ID, AUTHOR_ID)).toEqual(['PUBLIC']);
    expect(await getAllowedPostVisibilities(db, null, AUTHOR_ID)).toEqual(['PUBLIC']);

    expect(
      await canViewerSeePost(db, STRANGER_ID, { authorId: AUTHOR_ID, visibility: 'FRIENDS' }),
    ).toBe(false);
    expect(
      await canViewerSeePost(db, STRANGER_ID, { authorId: AUTHOR_ID, visibility: 'ONLY_ME' }),
    ).toBe(false);
    expect(await canViewerSeePost(db, null, { authorId: AUTHOR_ID, visibility: 'FRIENDS' })).toBe(
      false,
    );
    expect(await canViewerSeePost(db, null, { authorId: AUTHOR_ID, visibility: 'PUBLIC' })).toBe(
      true,
    );
  });
});

describe('neutral post-types helpers', () => {
  it('formats relative and absolute UTC timestamps cleanly', () => {
    const base = Date.parse('2026-12-02T12:00:00.000Z');
    expect(formatPostTimestamp('2026-12-02T11:59:45.000Z', base)).toBe('Just now');
    expect(formatPostTimestamp('2026-12-02T11:45:00.000Z', base)).toBe('15m');
    expect(formatPostTimestamp('2026-12-02T09:00:00.000Z', base)).toBe('3h');
    expect(formatPostTimestamp('2026-11-30T12:00:00.000Z', base)).toBe('2d');
    expect(formatPostTimestamp('2026-10-01T12:00:00.000Z', base)).toBe('Oct 1, 2026');
  });

  it('builds safe meta descriptions for text and photo-only posts', () => {
    const author = { id: AUTHOR_ID, name: 'Alice', username: 'alice', image: null };
    expect(buildPostMetaDescription({ author, content: 'Hello   world\n!', media: [] })).toBe(
      'Hello world !',
    );
    expect(
      buildPostMetaDescription({
        author,
        content: 'x'.repeat(200),
        media: [],
      }),
    ).toHaveLength(155);
    expect(
      buildPostMetaDescription({
        author,
        content: null,
        media: [
          {
            id: '1',
            secureUrl: 'https://res.cloudinary.com/demo/image/upload/a.jpg',
            mimeType: 'image/jpeg',
            width: 100,
            height: 100,
            displayOrder: 0,
          },
          {
            id: '2',
            secureUrl: 'https://res.cloudinary.com/demo/image/upload/b.jpg',
            mimeType: 'image/jpeg',
            width: 100,
            height: 100,
            displayOrder: 1,
          },
        ],
      }),
    ).toBe('Alice shared 2 photos on SocialBook.');
  });
});
