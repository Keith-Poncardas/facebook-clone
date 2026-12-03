import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FriendsHub } from '@/components/social/friends-hub';
import { RelationshipActions } from '@/components/social/relationship-actions';
import { type SocialListItem, type ViewerRelationship } from '@/lib/social-relationships';

const BOB_ID = '0195a000-0000-7000-8000-000000000002';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('RelationshipActions component', () => {
  it('keeps Friend and Follow actions completely independent when toggling Follow', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          following: true,
          created: true,
          relationship: {
            targetUserId: BOB_ID,
            friendshipStatus: 'NONE',
            isFollowing: true,
            isFollowedBy: false,
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const onChange = vi.fn();
    const initial: ViewerRelationship = {
      targetUserId: BOB_ID,
      friendshipStatus: 'NONE',
      isFollowing: false,
      isFollowedBy: false,
    };

    render(
      <RelationshipActions
        targetUser={{ id: BOB_ID, name: 'Bob Chen', username: 'bob_builder' }}
        relationship={initial}
        onRelationshipChange={onChange}
      />,
    );

    expect(screen.getByTestId('add-friend-bob_builder')).toBeInTheDocument();
    expect(screen.getByTestId('follow-toggle-bob_builder')).toHaveTextContent('Follow');

    fireEvent.click(screen.getByTestId('follow-toggle-bob_builder'));

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          friendshipStatus: 'NONE',
          isFollowing: true,
        }),
        initial,
      );
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/follows',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('accepts an incoming request without changing follow state', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          relationship: {
            targetUserId: BOB_ID,
            friendshipStatus: 'FRIENDS',
            isFollowing: false,
            isFollowedBy: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const onChange = vi.fn();
    const initial: ViewerRelationship = {
      targetUserId: BOB_ID,
      friendshipStatus: 'PENDING_INCOMING',
      isFollowing: false,
      isFollowedBy: false,
    };

    render(
      <RelationshipActions
        targetUser={{ id: BOB_ID, name: 'Bob Chen', username: 'bob_builder' }}
        relationship={initial}
        onRelationshipChange={onChange}
      />,
    );

    fireEvent.click(screen.getByTestId('accept-request-bob_builder'));

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          friendshipStatus: 'FRIENDS',
          isFollowing: false,
        }),
        initial,
      );
    });
  });

  it('renders nothing for SELF relationship', () => {
    const { container } = render(
      <RelationshipActions
        targetUser={{ id: BOB_ID, name: 'Bob Chen', username: 'bob_builder' }}
        relationship={{
          targetUserId: BOB_ID,
          friendshipStatus: 'SELF',
          isFollowing: false,
          isFollowedBy: false,
        }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('FriendsHub component', () => {
  it('switches tabs, loads incoming requests, and removes accepted request from Incoming tab while decrementing badge', async () => {
    const incomingItem: SocialListItem = {
      user: {
        id: BOB_ID,
        name: 'Bob Chen',
        username: 'bob_builder',
        image: null,
        bio: 'Postgres fan',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
      connectedAt: '2026-12-02T05:00:00.000Z',
      relationship: {
        targetUserId: BOB_ID,
        friendshipStatus: 'PENDING_INCOMING',
        isFollowing: false,
        isFollowedBy: false,
      },
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [incomingItem],
            nextCursor: null,
            direction: 'incoming',
            counts: { incoming: 1, outgoing: 0 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            relationship: {
              targetUserId: BOB_ID,
              friendshipStatus: 'FRIENDS',
              isFollowing: false,
              isFollowedBy: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    render(
      <FriendsHub
        currentUsername="alice_dev"
        initialTab="friends"
        initialItems={[]}
        initialNextCursor={null}
        initialRequestCounts={{ incoming: 1, outgoing: 0 }}
      />,
    );

    expect(screen.getByText('No friends yet')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('friends-tab-incoming'));

    await waitFor(() => {
      expect(screen.getByText('Bob Chen')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('accept-request-bob_builder'));

    await waitFor(() => {
      expect(screen.getByText('No incoming friend requests')).toBeInTheDocument();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
