// @vitest-environment jsdom
import * as React from 'react';
import { type PresenceStatus, type PresenceStatusEvent } from '@repo/shared';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactsWidget } from '../contacts-widget';

const pushMock = vi.fn();
const presenceListeners = new Set<(event: PresenceStatusEvent) => void>();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
  }),
}));

vi.mock('@/components/realtime/realtime-provider', () => ({
  useRealtime: () => ({
    isConnected: true,
    queryPresence: vi.fn(async (ids: string[]) =>
      Object.fromEntries(ids.map((id) => [id, 'offline' as PresenceStatus])),
    ),
    subscribePresence: vi.fn(),
    unsubscribePresence: vi.fn(),
    onPresenceUpdate: (cb: (event: PresenceStatusEvent) => void) => {
      presenceListeners.add(cb);
      return () => presenceListeners.delete(cb);
    },
  }),
}));

describe('ContactsWidget', () => {
  beforeEach(() => {
    presenceListeners.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updates contact online presence in real time and opens direct chat on click', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          conversation: { id: '019501a0-0000-7000-8000-000000000077' },
          created: true,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <ContactsWidget
        initialContacts={[
          {
            id: '019501a0-0000-7000-8000-000000000002',
            name: 'Grace Hopper',
            username: 'grace_h',
            image: null,
          },
        ]}
      />,
    );

    const presenceDot = screen.getByTestId('contact-presence-grace_h');
    expect(presenceDot.getAttribute('data-status')).toBe('offline');

    act(() => {
      for (const listener of presenceListeners) {
        listener({
          userId: '019501a0-0000-7000-8000-000000000002',
          status: 'online',
        });
      }
    });

    expect(screen.getByTestId('contact-presence-grace_h').getAttribute('data-status')).toBe(
      'online',
    );
    expect(screen.getByText('1 online')).toBeTruthy();

    fireEvent.click(screen.getByTestId('contact-row-grace_h'));

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/messages?c=019501a0-0000-7000-8000-000000000077');
    });
  });
});
