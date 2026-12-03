import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type PostDto } from '@/lib/post-types';
import { NewsfeedView } from '../newsfeed-view';
import { PostCard } from '../post-card';
import { SharedPostEmbed } from '../shared-post-embed';

function makePost(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: '0195a000-0000-7000-8000-000000000101',
    author: {
      id: '0195a000-0000-7000-8000-000000000011',
      name: 'Alice Demo',
      username: 'alicedemo',
      image: null,
    },
    content: 'Public post body',
    visibility: 'PUBLIC',
    isShare: false,
    sharedPostId: null,
    sharedPost: null,
    media: [],
    counts: { likes: 2, comments: 0, shares: 1 },
    viewerHasLiked: false,
    isAuthor: false,
    editedAt: null,
    createdAt: '2026-12-02T05:00:00.000Z',
    updatedAt: '2026-12-02T05:00:00.000Z',
    ...overrides,
  };
}

describe('P3-S3 PostCard Likes, Shares, SharedPostEmbed & NewsfeedView', () => {
  it('optimistically toggles Like/Unlike and rolls back with error alert on server failure', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ postId: '0195a000-0000-7000-8000-000000000101', liked: true, likesCount: 3 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Temporary failure' } }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    render(<PostCard post={makePost()} isAuthenticated={true} />);

    const likeButton = screen.getByRole('button', { name: 'Like post' });
    expect(likeButton.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('post-likes-count-0195a000-0000-7000-8000-000000000101').textContent).toContain('2 likes');

    fireEvent.click(likeButton);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Unlike post' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByTestId('post-likes-count-0195a000-0000-7000-8000-000000000101').textContent).toContain('3 likes');
    });

    // Second click (unlike) fails -> rolls back cleanly to liked=true, likes=3
    fireEvent.click(screen.getByRole('button', { name: 'Unlike post' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Temporary failure');
      expect(screen.getByRole('button', { name: 'Unlike post' }).getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByTestId('post-likes-count-0195a000-0000-7000-8000-000000000101').textContent).toContain('3 likes');
    });

    fetchSpy.mockRestore();
  });

  it('disables in-app Share for non-public posts and opens SharePostDialog for PUBLIC posts', async () => {
    const publicPost = makePost({ visibility: 'PUBLIC' });
    const sharedResultPost = makePost({
      id: '0195a000-0000-7000-8000-000000000505',
      content: 'Great insight!',
      isShare: true,
      sharedPostId: publicPost.id,
      sharedPost: {
        status: 'AVAILABLE',
        post: {
          id: publicPost.id,
          author: publicPost.author,
          content: publicPost.content,
          visibility: 'PUBLIC',
          media: [],
          editedAt: null,
          createdAt: publicPost.createdAt,
        },
      },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          post: sharedResultPost,
          sharedOriginalPostId: publicPost.id,
          originalSharesCount: 2,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const onShared = vi.fn();

    const { rerender } = render(
      <PostCard post={makePost({ visibility: 'FRIENDS' })} isAuthenticated={true} />,
    );
    expect((screen.getByRole('button', { name: 'Share' }) as HTMLButtonElement).disabled).toBe(true);

    rerender(<PostCard post={publicPost} isAuthenticated={true} onShared={onShared} />);
    const shareButton = screen.getByRole('button', { name: 'Share' }) as HTMLButtonElement;
    expect(shareButton.disabled).toBe(false);

    fireEvent.click(shareButton);
    expect(screen.getByRole('heading', { name: 'Share post' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Add commentary (optional)'), {
      target: { value: 'Great insight!' },
    });
    fireEvent.click(screen.getByRole('button', { name: /share post/i }));

    await waitFor(() => {
      expect(onShared).toHaveBeenCalledWith({
        post: sharedResultPost,
        sharedOriginalPostId: publicPost.id,
        originalSharesCount: 2,
      });
    });

    fetchSpy.mockRestore();
  });

  it('renders AVAILABLE shared embed and graceful "Post unavailable" placeholder without leaking metadata', () => {
    const { rerender } = render(
      <SharedPostEmbed
        sharedPost={{
          status: 'AVAILABLE',
          post: {
            id: '0195a000-0000-7000-8000-000000000303',
            author: { id: 'u2', name: 'Bob Author', username: 'bobauthor', image: null },
            content: 'Embedded public body',
            visibility: 'PUBLIC',
            media: [],
            editedAt: null,
            createdAt: '2026-12-02T04:00:00.000Z',
          },
        }}
      />,
    );

    expect(screen.getByText('Bob Author')).toBeTruthy();
    expect(screen.getByText('Embedded public body')).toBeTruthy();

    rerender(<SharedPostEmbed sharedPost={{ status: 'UNAVAILABLE' }} />);
    expect(screen.getByTestId('shared-post-unavailable')).toBeTruthy();
    expect(screen.getByText('Post unavailable')).toBeTruthy();
    expect(screen.queryByText('Bob Author')).toBeNull();
    expect(screen.queryByText('Embedded public body')).toBeNull();
  });

  it('copies shareable post link with confirmation state', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<PostCard post={makePost()} isAuthenticated={false} />);
    fireEvent.click(screen.getByRole('button', { name: /copy link/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining('/posts/0195a000-0000-7000-8000-000000000101'),
      );
      expect(screen.getByText('Copied')).toBeTruthy();
    });
  });

  it('NewsfeedView loads additional cursor pages via Load more button without duplicates', async () => {
    const post1 = makePost({ id: '0195a000-0000-7000-8000-000000000401', content: 'First feed post' });
    const post2 = makePost({ id: '0195a000-0000-7000-8000-000000000402', content: 'Second feed post' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [post1, post2], nextCursor: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    render(
      <NewsfeedView
        user={{ id: 'u1', name: 'Alice Demo', username: 'alicedemo', image: null }}
        initialPosts={[post1]}
        initialNextCursor="cursor-page-2"
      />,
    );

    expect(screen.getByText('First feed post')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more posts' }));

    await waitFor(() => {
      expect(screen.getByText('Second feed post')).toBeTruthy();
    });

    // Deduplicated: First feed post still appears once
    expect(screen.getAllByText('First feed post')).toHaveLength(1);
    expect(screen.getByText("You're all caught up.")).toBeTruthy();
    fetchSpy.mockRestore();
  });
});
