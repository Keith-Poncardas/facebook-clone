// @vitest-environment jsdom
import { type ReactNode } from 'react';
import { AppError } from '@repo/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewsfeedView } from '@/components/posts/newsfeed-view';
import {
  type StoryAuthorDto,
  type StoryFeedResponseDto,
  type StoryGroupDto,
  type StoryItemDto,
} from '@/lib/story-types';
import { StoryAvatar } from '../story-avatar';
import { StoryCreatorDialog } from '../story-creator-dialog';
import { StoryStateCard } from '../story-state-card';
import { StoryTray } from '../story-tray';
import { StoryViewer } from '../story-viewer';

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => '/feed',
  redirect: vi.fn(),
}));

vi.mock('@/components/layout/app-shell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => (
    <div data-testid="mock-app-shell">{children}</div>
  ),
}));

const CURRENT_USER: StoryAuthorDto = {
  id: '01950000-0000-7000-8000-000000000001',
  name: 'Keith Ralph',
  username: 'keith',
  image: 'https://res.cloudinary.com/demo/image/upload/v1/keith.jpg',
};

const ALICE: StoryAuthorDto = {
  id: '01950000-0000-7000-8000-000000000002',
  name: 'Alice Wonder',
  username: 'alice',
  image: 'https://res.cloudinary.com/demo/image/upload/v1/alice.jpg',
};

const BOB: StoryAuthorDto = {
  id: '01950000-0000-7000-8000-000000000003',
  name: 'Bob Builder',
  username: 'bob',
  image: null,
};

function makeStory(overrides: Partial<StoryItemDto> & { id: string; authorId: string }): StoryItemDto {
  return {
    type: 'TEXT',
    visibility: 'PUBLIC',
    imageUrl: null,
    imageWidth: null,
    imageHeight: null,
    textContent: 'Sunny morning!',
    backgroundStyle: 'OCEAN_BLUE',
    createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString(),
    hasViewed: false,
    heartCount: 0,
    viewerHasHearted: false,
    viewCount: null,
    ...overrides,
  };
}

function makeFeed(overrides: Partial<StoryFeedResponseDto> = {}): StoryFeedResponseDto {
  const aliceS1 = makeStory({
    id: '01950000-0000-7000-8000-000000000101',
    authorId: ALICE.id,
    textContent: 'Alice slide 1',
    backgroundStyle: 'OCEAN_BLUE',
  });
  const aliceS2 = makeStory({
    id: '01950000-0000-7000-8000-000000000102',
    authorId: ALICE.id,
    type: 'IMAGE',
    textContent: null,
    backgroundStyle: null,
    imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/alice-story.jpg',
    createdAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  });
  const bobS1 = makeStory({
    id: '01950000-0000-7000-8000-000000000103',
    authorId: BOB.id,
    textContent: 'Bob seen slide',
    backgroundStyle: 'MIDNIGHT_SLATE',
    hasViewed: true,
    createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
  });

  return {
    ownGroup: null,
    groups: [
      {
        author: ALICE,
        isOwn: false,
        hasUnseen: true,
        latestStoryCreatedAt: aliceS2.createdAt,
        stories: [aliceS1, aliceS2],
      },
      {
        author: BOB,
        isOwn: false,
        hasUnseen: false,
        latestStoryCreatedAt: bobS1.createdAt,
        stories: [bobS1],
      },
    ],
    ownActiveCount: 0,
    maxActiveStories: 3,
    ...overrides,
  };
}

describe('Stories UI — StoryTray, StoryCreatorDialog, StoryViewer & Fallbacks', () => {
  beforeEach(() => {
    pushMock.mockReset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('AC-1: renders StoryTray directly below PostComposer with grouped cards and unseen/seen ring states', () => {
    const feed = makeFeed();
    render(
      <NewsfeedView
        user={CURRENT_USER}
        initialPosts={[]}
        initialNextCursor={null}
        initialStoryFeed={feed}
      />,
    );

    const tray = screen.getByTestId('story-tray');
    expect(tray).toBeTruthy();

    // Create story card always present; Your story absent when ownGroup is null
    expect(screen.getByTestId('create-story-card')).toBeTruthy();
    expect(screen.queryByTestId('own-story-card')).toBeNull();

    // Alice has 2 stories collapsed into ONE card with unseen ring; Bob has seen ring
    const aliceCard = screen.getByTestId('story-card-alice');
    const bobCard = screen.getByTestId('story-card-bob');
    expect(aliceCard.getAttribute('data-ring')).toBe('unseen');
    expect(bobCard.getAttribute('data-ring')).toBe('seen');
    expect(within(aliceCard).getByText('2')).toBeTruthy();
  });

  it('AC-2: Image Story mode has zero caption inputs, rejects GIF client-side, and publishes IMAGE story', async () => {
    const createdStory = makeStory({
      id: '01950000-0000-7000-8000-000000000201',
      authorId: CURRENT_USER.id,
      type: 'IMAGE',
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/my-story.jpg',
      textContent: null,
      backgroundStyle: null,
      viewCount: 0,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/uploads') {
        return new Response(
          JSON.stringify({
            asset: {
              id: '01950000-0000-7000-8000-000000000777',
              secureUrl: createdStory.imageUrl,
              mimeType: 'image/jpeg',
              width: 1080,
              height: 1920,
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/stories' && init?.method === 'POST') {
        return new Response(JSON.stringify({ story: createdStory, activeCount: 1 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onStoryCreated = vi.fn();
    render(
      <StoryCreatorDialog
        open={true}
        onOpenChange={vi.fn()}
        ownActiveCount={0}
        maxActiveStories={3}
        hasOwnStories={false}
        onStoryCreated={onStoryCreated}
      />,
    );

    // Strictly zero caption or textarea inputs in IMAGE mode
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByPlaceholderText(/caption/i)).toBeNull();

    const fileInput = screen.getByLabelText('Upload story image') as HTMLInputElement;

    // GIF rejected client-side without touching /api/uploads
    const gif = new File([new Uint8Array(128)], 'bad.gif', { type: 'image/gif' });
    fireEvent.change(fileInput, { target: { files: [gif] } });
    expect(await screen.findByRole('alert')).toHaveTextContent(/GIFs are not supported/i);
    expect(fetchMock).not.toHaveBeenCalled();

    // Valid JPEG uploads & publishes
    const jpg = new File([new Uint8Array(512)], 'good.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [jpg] } });
    await waitFor(() => {
      expect(screen.getByAltText('Selected story preview')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Share story' }));

    await waitFor(() => {
      expect(onStoryCreated).toHaveBeenCalledWith(createdStory, 1);
    });

    const createCall = fetchMock.mock.calls.find(([u]) => u === '/api/stories');
    expect(createCall).toBeTruthy();
    expect(JSON.parse(String(createCall?.[1]?.body))).toEqual({
      type: 'IMAGE',
      mediaAssetId: '01950000-0000-7000-8000-000000000777',
      visibility: 'PUBLIC',
    });
  });

  it('AC-3: Text Story mode exposes exact 3 background presets, 280-char counter, and PUBLIC/PRIVATE toggle', async () => {
    const createdTextStory = makeStory({
      id: '01950000-0000-7000-8000-000000000202',
      authorId: CURRENT_USER.id,
      type: 'TEXT',
      visibility: 'PRIVATE',
      textContent: 'Private thought today',
      backgroundStyle: 'SUNSET_CORAL',
      viewCount: 0,
    });

    const fetchMock = vi.fn<
      (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
    >(async () =>
      new Response(JSON.stringify({ story: createdTextStory, activeCount: 1 }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const onStoryCreated = vi.fn();
    render(
      <StoryCreatorDialog
        open={true}
        onOpenChange={vi.fn()}
        ownActiveCount={0}
        maxActiveStories={3}
        hasOwnStories={false}
        onStoryCreated={onStoryCreated}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Text story/i }));

    // Exactly 3 background style buttons
    const bgGroup = screen.getByRole('group', { name: 'Text story background styles' });
    expect(within(bgGroup).getAllByRole('button')).toHaveLength(3);

    fireEvent.click(screen.getByTestId('story-bg-SUNSET_CORAL'));
    expect(screen.getByTestId('text-story-preview').getAttribute('data-background')).toBe(
      'SUNSET_CORAL',
    );

    const textarea = screen.getByLabelText('Story text');
    fireEvent.change(textarea, { target: { value: 'Private thought today' } });
    expect(screen.getByText('21 / 280')).toBeTruthy();

    // Switch visibility to PRIVATE (Only you)
    fireEvent.click(screen.getByRole('button', { name: /Private/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Share story' }));

    await waitFor(() => {
      expect(onStoryCreated).toHaveBeenCalledWith(createdTextStory, 1);
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toEqual({
      type: 'TEXT',
      textContent: 'Private thought today',
      backgroundStyle: 'SUNSET_CORAL',
      visibility: 'PRIVATE',
    });
  });

  it('AC-4: blocks publishing when already at 3 active stories and offers shortcut to view own stories', () => {
    const onOpenOwnStories = vi.fn();
    render(
      <StoryCreatorDialog
        open={true}
        onOpenChange={vi.fn()}
        ownActiveCount={3}
        maxActiveStories={3}
        hasOwnStories={true}
        onStoryCreated={vi.fn()}
        onOpenOwnStories={onOpenOwnStories}
      />,
    );

    expect(screen.getByTestId('story-cap-alert')).toHaveTextContent(
      /Active story limit reached \(3 of 3\)/i,
    );
    expect(screen.getByRole('button', { name: 'Share story' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'View your stories' }));
    expect(onOpenOwnStories).toHaveBeenCalledTimes(1);
  });

  it('AC-5: StoryViewer plays 5s slideshow across stories & user groups, supports pause/resume & keyboard nav', () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ viewed: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const feed = makeFeed();
    const onClose = vi.fn();

    render(
      <StoryViewer
        groups={feed.groups}
        initialGroupIndex={0}
        onClose={onClose}
      />,
    );

    // Starts on Alice slide 1 (2 progress segments)
    expect(screen.getAllByTestId('story-progress-segment')).toHaveLength(2);
    expect(screen.getByText('Alice slide 1')).toBeTruthy();

    // Pause prevents auto-advance past 5s
    fireEvent.click(screen.getByRole('button', { name: 'Pause story' }));
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.getByText('Alice slide 1')).toBeTruthy();

    // Resume and advance 5000ms -> moves to Alice slide 2 (IMAGE)
    fireEvent.click(screen.getByRole('button', { name: 'Resume story' }));
    act(() => {
      vi.advanceTimersByTime(5050);
    });
    expect(screen.getByAltText('Story by Alice Wonder')).toBeTruthy();

    // Advance another 5000ms -> transitions to Bob's group
    act(() => {
      vi.advanceTimersByTime(5050);
    });
    expect(screen.getByText('Bob seen slide')).toBeTruthy();

    // ArrowLeft navigates back to Alice's last slide
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByAltText('Story by Alice Wonder')).toBeTruthy();

    // Escape closes viewer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AC-6: records views automatically, exposes author Viewers sheet & manual Delete freeing slot', async () => {
    const ownStory = makeStory({
      id: '01950000-0000-7000-8000-000000000301',
      authorId: CURRENT_USER.id,
      textContent: 'My active story',
      viewCount: 1,
    });
    const ownGroup: StoryGroupDto = {
      author: CURRENT_USER,
      isOwn: true,
      hasUnseen: false,
      latestStoryCreatedAt: ownStory.createdAt,
      stories: [ownStory],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/view') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ storyId: ownStory.id, viewed: true, viewedAt: new Date().toISOString() }),
          { status: 200 },
        );
      }
      if (url.endsWith('/views')) {
        return new Response(
          JSON.stringify({
            storyId: ownStory.id,
            totalViews: 1,
            viewers: [
              {
                user: ALICE,
                viewedAt: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/stories/${ownStory.id}`) && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({ deleted: true, id: ownStory.id, activeCount: 0 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <StoryTray
        currentUser={CURRENT_USER}
        initialFeed={makeFeed({
          ownGroup,
          ownActiveCount: 1,
        })}
      />,
    );

    // Open Your story card
    fireEvent.click(screen.getByTestId('own-story-card'));
    expect(screen.getByTestId('story-viewer')).toBeTruthy();

    // View recorded automatically
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/stories/${ownStory.id}/view`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    // Author opens Viewers list
    fireEvent.click(screen.getByRole('button', { name: /Viewers: 1/i }));
    expect(await screen.findByText('Alice Wonder')).toBeTruthy();
    expect(screen.getByText('@alice')).toBeTruthy();

    // Close viewers sheet and delete story
    fireEvent.click(screen.getByRole('button', { name: 'Close viewers list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete story' }));

    const confirmDialog = screen.getByRole('alertdialog');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Delete story' }));

    await waitFor(() => {
      expect(screen.queryByTestId('story-viewer')).toBeNull();
    });
    // Your story card disappears once last active own story is deleted
    expect(screen.queryByTestId('own-story-card')).toBeNull();
  });

  it('AC-7: StoryStateCard renders distinct expired vs unavailable fallback states', () => {
    const { rerender } = render(<StoryStateCard variant="expired" />);
    expect(screen.getByRole('heading', { name: 'Story expired' })).toBeTruthy();
    expect(screen.getByText(/expire after 24 hours/i)).toBeTruthy();

    rerender(<StoryStateCard variant="unavailable" />);
    expect(screen.getByRole('heading', { name: 'Story unavailable' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Newsfeed/i }).getAttribute('href')).toBe(
      '/feed',
    );
  });

  it('AC-7: /stories/[id] maps 410 -> Story expired and 403/404 -> neutral Story unavailable', async () => {
    const { default: StoryPage } = await import('@/app/stories/[id]/page');
    const authGuards = await import('@/lib/auth-guards');
    const storiesService = await import('@/lib/stories');
    const dbMod = await import('@repo/db');
    const searchMod = await import('@/lib/search');
    const messagingMod = await import('@/lib/messaging');
    const notificationsMod = await import('@/lib/notifications');

    vi.spyOn(dbMod, 'getDb').mockReturnValue({} as never);
    vi.spyOn(authGuards, 'requirePageSession').mockResolvedValue({
      user: { ...CURRENT_USER, email: 'k@example.com', themePreference: 'LIGHT' },
      session: { id: 'sess-1', userId: CURRENT_USER.id, expiresAt: new Date(Date.now() + 3600_000) },
    } as never);
    vi.spyOn(searchMod, 'listDiscoverPeople').mockResolvedValue({ items: [], nextCursor: null });
    vi.spyOn(messagingMod, 'getUnreadMessagesCount').mockResolvedValue(0);
    vi.spyOn(notificationsMod, 'getServerUnreadNotificationsCount').mockResolvedValue(0);

    // 410 Gone -> expired
    const getByIdSpy = vi
      .spyOn(storiesService, 'getStoryById')
      .mockRejectedValueOnce(AppError.gone('This story has expired.'));

    const expiredElement = await StoryPage({
      params: Promise.resolve({ id: '01950000-0000-7000-8000-000000000410' }),
    });
    const { unmount } = render(expiredElement);
    expect(screen.getByRole('heading', { name: 'Story expired' })).toBeTruthy();
    unmount();

    // 403 Forbidden (PRIVATE owned by another user) -> neutral unavailable
    getByIdSpy.mockRejectedValueOnce(AppError.forbidden('Private story'));
    const forbiddenElement = await StoryPage({
      params: Promise.resolve({ id: '01950000-0000-7000-8000-000000000403' }),
    });
    render(forbiddenElement);
    expect(screen.getByRole('heading', { name: 'Story unavailable' })).toBeTruthy();
    expect(screen.queryByText(/private/i)).toBeNull();
  }, 15_000);

  it('FEAT-003: non-author StoryViewer supports Heart toggle and Story Reply (auto-pauses while typing, sends clientRequestId, shows Reply sent)', async () => {
    const aliceStory = makeStory({
      id: '01950000-0000-7000-8000-000000000501',
      authorId: ALICE.id,
      textContent: 'Sunset walk',
      heartCount: 0,
      viewerHasHearted: false,
      hasViewed: false,
    });
    const aliceGroup: StoryGroupDto = {
      author: ALICE,
      isOwn: false,
      hasUnseen: true,
      latestStoryCreatedAt: aliceStory.createdAt,
      stories: [aliceStory],
    };
    const replyConvId = '01950000-0000-7000-8000-000000000701';

    const capturedReplyBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/view')) {
        return new Response(
          JSON.stringify({ storyId: aliceStory.id, viewed: true, viewedAt: new Date().toISOString() }),
          { status: 200 },
        );
      }
      if (url.endsWith('/heart')) {
        return new Response(
          JSON.stringify({ storyId: aliceStory.id, hearted: true, heartCount: 1 }),
          { status: 200 },
        );
      }
      if (url.endsWith('/reply')) {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedReplyBodies.push(parsedBody);
        return new Response(
          JSON.stringify({
            conversationId: replyConvId,
            createdConversation: true,
            deduplicated: false,
            message: {
              id: '01950000-0000-7000-8000-000000000801',
              conversationId: replyConvId,
              senderId: CURRENT_USER.id,
              sender: CURRENT_USER,
              senderDisplayName: CURRENT_USER.name,
              body: String(parsedBody.body ?? ''),
              hasStorySnapshot: true,
              storySnapshot: null,
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <StoryTray
        currentUser={CURRENT_USER}
        initialFeed={makeFeed({
          groups: [aliceGroup],
        })}
      />,
    );

    fireEvent.click(screen.getByTestId('story-card-alice'));
    expect(screen.getByTestId('story-interaction-footer')).toBeTruthy();

    // Toggle Heart ON
    const heartBtn = screen.getByTestId('story-heart-button');
    expect(heartBtn.getAttribute('data-hearted')).toBe('false');
    fireEvent.click(heartBtn);

    await waitFor(() => {
      expect(screen.getByTestId('story-heart-button').getAttribute('data-hearted')).toBe('true');
      expect(screen.getByTestId('story-heart-count')).toHaveTextContent('1');
    });

    // Focus reply input -> pauses story automatically
    const replyInput = screen.getByTestId('story-reply-input');
    fireEvent.focus(replyInput);
    expect(screen.getByRole('button', { name: 'Resume story' })).toBeTruthy();

    fireEvent.change(replyInput, { target: { value: 'Looks amazing!' } });
    fireEvent.submit(screen.getByTestId('story-reply-form'));

    const sentToast = await screen.findByTestId('story-reply-sent-toast');
    expect(sentToast.textContent).toContain('Reply sent');
    expect(within(sentToast).getByRole('link', { name: 'View chat' }).getAttribute('href')).toBe(
      `/messages?c=${replyConvId}`,
    );
    expect(capturedReplyBodies).toHaveLength(1);
    expect(capturedReplyBodies[0]).toMatchObject({ body: 'Looks amazing!' });
    expect(typeof capturedReplyBodies[0]?.clientRequestId).toBe('string');
  });

  it('FEAT-003: own story shows heart count pill when > 0 and omits non-author reply/heart footer', () => {
    const ownStory = makeStory({
      id: '01950000-0000-7000-8000-000000000601',
      authorId: CURRENT_USER.id,
      textContent: 'My hearted story',
      heartCount: 4,
      viewCount: 5,
    });
    const ownGroup: StoryGroupDto = {
      author: CURRENT_USER,
      isOwn: true,
      hasUnseen: false,
      latestStoryCreatedAt: ownStory.createdAt,
      stories: [ownStory],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );

    render(
      <StoryTray
        currentUser={CURRENT_USER}
        initialFeed={makeFeed({
          ownGroup,
          ownActiveCount: 1,
        })}
      />,
    );

    fireEvent.click(screen.getByTestId('own-story-card'));
    expect(screen.getByTestId('own-story-heart-count')).toHaveTextContent('4');
    expect(screen.queryByTestId('story-interaction-footer')).toBeNull();
  });

  it('FEAT-004: StoryAvatar opens StoryViewer on click, transitions unseen -> seen, clears stale ring, and falls back to profile link when none', async () => {
    const aliceStory = makeStory({
      id: '01950000-0000-7000-8000-000000000701',
      authorId: ALICE.id,
      textContent: 'Opened from ringed avatar!',
      hasViewed: false,
    });
    const aliceGroup: StoryGroupDto = {
      author: ALICE,
      isOwn: false,
      hasUnseen: true,
      latestStoryCreatedAt: aliceStory.createdAt,
      stories: [aliceStory],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `/api/stories/users/${ALICE.username}`) {
        return new Response(JSON.stringify({ group: aliceGroup }), { status: 200 });
      }
      if (url === `/api/stories/${aliceStory.id}/view` && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ storyId: aliceStory.id, viewed: true, viewedAt: new Date().toISOString() }),
          { status: 200 },
        );
      }
      if (url === `/api/stories/users/${BOB.username}`) {
        return new Response(JSON.stringify({ group: null }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onRingChange = vi.fn();

    render(
      <div>
        <StoryAvatar
          user={{ ...ALICE, storyRing: 'unseen' }}
          href={`/u/${ALICE.username}`}
          interactive
          testId="alice-ring-avatar"
          onStoryRingChange={onRingChange}
        />
        <StoryAvatar
          user={{ ...BOB, storyRing: 'unseen' }}
          href={`/u/${BOB.username}`}
          interactive
          testId="bob-stale-avatar"
        />
        <StoryAvatar
          user={{ ...CURRENT_USER, storyRing: 'none' }}
          href={`/u/${CURRENT_USER.username}`}
          interactive
          testId="self-none-avatar"
        />
      </div>,
    );

    // 1. Alice has unseen ring button -> clicking fetches /api/stories/users/alice, opens StoryViewer, and transitions ring to 'seen'
    const aliceBtn = screen.getByTestId('alice-ring-avatar');
    expect(aliceBtn.tagName).toBe('BUTTON');
    expect(aliceBtn.getAttribute('data-story-ring')).toBe('unseen');

    fireEvent.click(aliceBtn);
    expect(await screen.findByTestId('story-viewer')).toBeTruthy();
    expect(screen.getByText('Opened from ringed avatar!')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByTestId('alice-ring-avatar').getAttribute('data-story-ring')).toBe('seen');
      expect(onRingChange).toHaveBeenCalledWith('seen');
    });

    // Close viewer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('story-viewer')).toBeNull();

    // 2. Bob has stale ring (server returns group: null) -> clears ring to 'none' cleanly without opening viewer
    fireEvent.click(screen.getByTestId('bob-stale-avatar'));
    await waitFor(() => {
      expect(screen.getByTestId('bob-stale-avatar').getAttribute('data-story-ring')).toBe('none');
    });
    expect(screen.queryByTestId('story-viewer')).toBeNull();

    // 3. Current user with storyRing='none' renders plain profile Link (not a story button)
    const selfAvatar = screen.getByTestId('self-none-avatar');
    expect(selfAvatar.getAttribute('data-story-ring')).toBe('none');
    expect(selfAvatar.closest('a')?.getAttribute('href')).toBe(`/u/${CURRENT_USER.username}`);
    expect(selfAvatar.closest('button')).toBeNull();
  });
});
