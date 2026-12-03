import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type PostDto, type PostMediaDto } from '@/lib/post-types';
import { uploadPostImagesSequentially } from '@/lib/upload-client';
import { PostCard } from '../post-card';
import { PostComposer } from '../post-composer';
import { PostPhotoGrid } from '../post-photo-grid';

function makeMedia(count: number): PostMediaDto[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `0195a000-0000-7000-8000-00000000020${idx}`,
    secureUrl: `https://res.cloudinary.com/demo/image/upload/photo-${idx + 1}.jpg`,
    mimeType: 'image/jpeg',
    width: 800,
    height: 600,
    displayOrder: idx,
  }));
}

function makePost(overrides: Partial<PostDto> = {}): PostDto {
  return {
    id: '0195a000-0000-7000-8000-000000000101',
    author: {
      id: '0195a000-0000-7000-8000-000000000011',
      name: 'Alice Demo',
      username: 'alicedemo',
      image: null,
    },
    content: 'Safe text with <script>alert(1)</script> preserved literally.',
    visibility: 'FRIENDS',
    isShare: false,
    sharedPostId: null,
    sharedPost: null,
    media: [],
    counts: { likes: 3, comments: 1, shares: 0 },
    viewerHasLiked: false,
    isAuthor: true,
    editedAt: null,
    createdAt: '2026-12-02T05:00:00.000Z',
    updatedAt: '2026-12-02T05:00:00.000Z',
    ...overrides,
  };
}

describe('PostPhotoGrid', () => {
  it.each([1, 2, 3, 4])('renders %i-image photo grid and opens Lightbox with navigation', (count) => {
    const media = makeMedia(count);
    const { unmount } = render(<PostPhotoGrid media={media} authorName="Alice Demo" />);

    const grid = screen.getByTestId('post-photo-grid');
    expect(grid.getAttribute('data-count')).toBe(String(count));

    const firstButton = screen.getByRole('button', {
      name: `View photo 1 of ${count} from Alice Demo`,
    });
    fireEvent.click(firstButton);

    expect(screen.getByText(`Photo 1 of ${count}`)).toBeTruthy();

    if (count > 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
      expect(screen.getByText(`Photo 2 of ${count}`)).toBeTruthy();

      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByText(`Photo 1 of ${count}`)).toBeTruthy();
    }

    unmount();
  });
});

describe('PostCard', () => {
  it('renders plain escaped text, visibility badge, and author-only options menu', () => {
    const { rerender } = render(<PostCard post={makePost({ isAuthor: true })} />);

    expect(
      screen.getByText('Safe text with <script>alert(1)</script> preserved literally.'),
    ).toBeTruthy();
    expect(screen.getByText('Friends')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Post options' })).toBeTruthy();

    rerender(<PostCard post={makePost({ isAuthor: false, visibility: 'PUBLIC' })} />);
    expect(screen.queryByRole('button', { name: 'Post options' })).toBeNull();
    expect(screen.getByText('Public')).toBeTruthy();
  });
});

describe('PostComposer & sequential single-file upload client', () => {
  it('disables submit until text or image is entered and submits selected visibility', async () => {
    const createdPost = makePost({ content: 'Fresh update', visibility: 'ONLY_ME' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ post: createdPost }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const onPostCreated = vi.fn();

    render(
      <PostComposer
        user={{ id: 'u1', name: 'Alice Demo', username: 'alicedemo', image: null }}
        onPostCreated={onPostCreated}
      />,
    );

    // Open the Facebook-style Create post modal from the compact trigger pill
    fireEvent.click(screen.getByTestId('post-composer-trigger'));

    const submitButton = screen.getByRole('button', { name: 'Post' });
    expect((submitButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText('Post content'), {
      target: { value: 'Fresh update' },
    });
    fireEvent.change(screen.getByLabelText('Post visibility'), {
      target: { value: 'ONLY_ME' },
    });

    expect((submitButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(onPostCreated).toHaveBeenCalledWith(createdPost);
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/posts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          content: 'Fresh update',
          visibility: 'ONLY_ME',
          mediaAssetIds: [],
        }),
      }),
    );
    fetchSpy.mockRestore();
  });

  it('uploads multiple files sequentially one file per request and enforces max 4 images', async () => {
    const calls: string[] = [];
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const form = init?.body as FormData;
      const file = form.get('file') as File;
      calls.push(`${file.name}:${String(form.get('purpose'))}`);
      return new Response(
        JSON.stringify({
          asset: {
            id: `asset-${calls.length}`,
            secureUrl: `https://res.cloudinary.com/demo/image/upload/${file.name}`,
            mimeType: 'image/png',
            width: 100,
            height: 100,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const files = [1, 2, 3].map(
      (n) => new File([new Uint8Array([1, 2, 3])], `img${n}.png`, { type: 'image/png' }),
    );

    const { uploaded, errors } = await uploadPostImagesSequentially(files, {
      currentCount: 2,
      fetchImpl: mockFetch,
    });

    expect(calls).toEqual(['img1.png:POST_IMAGE', 'img2.png:POST_IMAGE']);
    expect(uploaded).toHaveLength(2);
    expect(errors[0]).toContain('Only 2 more images');
  });
});
