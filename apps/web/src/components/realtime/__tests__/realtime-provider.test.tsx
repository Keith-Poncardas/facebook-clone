import * as React from 'react';
import { SOCKET_EVENTS } from '@repo/shared';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RealtimeProvider,
  type RealtimeSocketFactory,
  type RealtimeSocketLike,
  type RealtimeTokenFetcher,
  useRealtime,
} from '../realtime-provider';

const USER_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const CONV_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890c1';

interface MockSocketController {
  socket: RealtimeSocketLike;
  emitCalls: Array<{ event: string; args: unknown[] }>;
  authCallback: ((cb: (data: Record<string, unknown>) => void) => void) | null;
  trigger: (event: string, ...args: unknown[]) => void;
  disconnectSpy: ReturnType<typeof vi.fn>;
}

function createMockSocketFactory(): {
  factory: RealtimeSocketFactory;
  controllers: MockSocketController[];
} {
  const controllers: MockSocketController[] = [];

  const factory: RealtimeSocketFactory = (_url, options) => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const emitCalls: Array<{ event: string; args: unknown[] }> = [];
    const disconnectSpy = vi.fn(() => {
      socket.connected = false;
    });

    const socket: RealtimeSocketLike = {
      connected: false,
      io: { opts: { reconnection: true } },
      connect: vi.fn(),
      disconnect: disconnectSpy,
      emit: vi.fn((event: string, ...args: unknown[]) => {
        emitCalls.push({ event, args });
        const maybeAck = args[args.length - 1];
        if (typeof maybeAck === 'function') {
          if (event === SOCKET_EVENTS.CONVERSATION_JOIN) {
            const payload = args[0] as { conversationId: string };
            maybeAck({ ok: true, conversationId: payload.conversationId });
          } else if (event === SOCKET_EVENTS.PRESENCE_QUERY) {
            const payload = args[0] as { userIds: string[] };
            maybeAck({
              ok: true,
              statuses: Object.fromEntries(payload.userIds.map((id) => [id, 'online'])),
            });
          }
        }
      }),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
      }),
      off: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.get(event)?.delete(listener);
      }),
    };

    const controller: MockSocketController = {
      socket,
      emitCalls,
      authCallback:
        typeof options.auth === 'function'
          ? (options.auth as (cb: (data: Record<string, unknown>) => void) => void)
          : null,
      disconnectSpy,
      trigger(event: string, ...args: unknown[]) {
        if (event === 'connect') {
          socket.connected = true;
        } else if (event === 'disconnect') {
          socket.connected = false;
        }
        for (const fn of listeners.get(event) ?? []) {
          fn(...args);
        }
      },
    };

    controllers.push(controller);
    return socket;
  };

  return { factory, controllers };
}

function StatusProbe({
  onContext,
}: {
  onContext?: (ctx: ReturnType<typeof useRealtime>) => void;
}) {
  const ctx = useRealtime();
  React.useEffect(() => {
    onContext?.(ctx);
  }, [ctx, onContext]);

  return <div data-testid="rt-status">{ctx.status}</div>;
}

describe('RealtimeProvider & useRealtime', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('degrades silently to idle without fetching tokens when realtimeUrl is empty', () => {
    const tokenFetcher = vi.fn<RealtimeTokenFetcher>();
    const { factory, controllers } = createMockSocketFactory();

    render(
      <RealtimeProvider
        userId={USER_ID}
        realtimeUrl=""
        tokenFetcher={tokenFetcher}
        socketFactory={factory}
      >
        <StatusProbe />
      </RealtimeProvider>,
    );

    expect(screen.getByTestId('rt-status').textContent).toBe('idle');
    expect(tokenFetcher).not.toHaveBeenCalled();
    expect(controllers).toHaveLength(0);
  });

  it('fetches fresh tokens via auth callback, sends periodic heartbeats, and re-joins rooms on reconnect', async () => {
    vi.useFakeTimers();
    let tokenSeq = 0;
    const tokenFetcher = vi.fn<RealtimeTokenFetcher>(async () => ({
      status: 'ok',
      token: `signed-token-${++tokenSeq}`,
    }));
    const { factory, controllers } = createMockSocketFactory();
    let latestCtx: ReturnType<typeof useRealtime> | null = null;

    render(
      <RealtimeProvider
        userId={USER_ID}
        realtimeUrl="http://localhost:4000"
        heartbeatIntervalMs={25_000}
        tokenFetcher={tokenFetcher}
        socketFactory={factory}
      >
        <StatusProbe onContext={(ctx) => { latestCtx = ctx; }} />
      </RealtimeProvider>,
    );

    expect(screen.getByTestId('rt-status').textContent).toBe('connecting');
    const ctrl = controllers[0]!;
    expect(ctrl.authCallback).not.toBeNull();

    // First connect auth fetch
    const firstAuth = await new Promise<Record<string, unknown>>((resolve) => {
      ctrl.authCallback!(resolve);
    });
    expect(firstAuth).toEqual({ token: 'signed-token-1' });

    act(() => {
      ctrl.trigger('connect');
    });
    expect(screen.getByTestId('rt-status').textContent).toBe('connected');

    // Join a conversation room
    await act(async () => {
      const ack = await latestCtx!.joinConversation(CONV_ID);
      expect(ack).toEqual({ ok: true, conversationId: CONV_ID });
    });

    // Heartbeat fires after 25s
    act(() => {
      vi.advanceTimersByTime(25_000);
    });
    expect(
      ctrl.emitCalls.some((call) => call.event === SOCKET_EVENTS.PRESENCE_HEARTBEAT),
    ).toBe(true);

    // Simulate disconnect -> fresh token fetch -> reconnect auto-rejoins room
    act(() => {
      ctrl.trigger('disconnect');
    });
    expect(screen.getByTestId('rt-status').textContent).toBe('reconnecting');

    const secondAuth = await new Promise<Record<string, unknown>>((resolve) => {
      ctrl.authCallback!(resolve);
    });
    expect(secondAuth).toEqual({ token: 'signed-token-2' });

    ctrl.emitCalls.length = 0;
    act(() => {
      ctrl.trigger('connect');
    });
    expect(
      ctrl.emitCalls.some(
        (call) =>
          call.event === SOCKET_EVENTS.CONVERSATION_JOIN &&
          (call.args[0] as { conversationId: string }).conversationId === CONV_ID,
      ),
    ).toBe(true);

    // Eviction removes room so subsequent reconnect does NOT re-join it
    act(() => {
      ctrl.trigger(SOCKET_EVENTS.CONVERSATION_EVICTED, {
        userId: USER_ID,
        conversationId: CONV_ID,
        reason: 'removed',
      });
    });

    ctrl.emitCalls.length = 0;
    act(() => {
      ctrl.trigger('disconnect');
      ctrl.trigger('connect');
    });
    expect(
      ctrl.emitCalls.some((call) => call.event === SOCKET_EVENTS.CONVERSATION_JOIN),
    ).toBe(false);
  });

  it('halts reconnection cleanly on 401 unauthorized token fetch', async () => {
    const tokenFetcher = vi.fn<RealtimeTokenFetcher>(async () => ({
      status: 'unauthorized',
    }));
    const { factory, controllers } = createMockSocketFactory();

    render(
      <RealtimeProvider
        userId={USER_ID}
        realtimeUrl="http://localhost:4000"
        tokenFetcher={tokenFetcher}
        socketFactory={factory}
      >
        <StatusProbe />
      </RealtimeProvider>,
    );

    const ctrl = controllers[0]!;
    await act(async () => {
      await new Promise<Record<string, unknown>>((resolve) => {
        ctrl.authCallback!(resolve);
      });
    });

    expect(screen.getByTestId('rt-status').textContent).toBe('disconnected');
    expect(ctrl.socket.io?.opts?.reconnection).toBe(false);
    expect(ctrl.disconnectSpy).toHaveBeenCalled();
  });

  it('halts reconnection and disconnects cleanly on server realtime:disconnected event', () => {
    const tokenFetcher = vi.fn<RealtimeTokenFetcher>(async () => ({
      status: 'ok',
      token: 'tok',
    }));
    const { factory, controllers } = createMockSocketFactory();
    const onDisconnectedSpy = vi.fn();

    function ListenerProbe() {
      const { status, onDisconnected } = useRealtime();
      React.useEffect(() => onDisconnected(onDisconnectedSpy), [onDisconnected]);
      return <div data-testid="rt-status">{status}</div>;
    }

    render(
      <RealtimeProvider
        userId={USER_ID}
        realtimeUrl="http://localhost:4000"
        tokenFetcher={tokenFetcher}
        socketFactory={factory}
      >
        <ListenerProbe />
      </RealtimeProvider>,
    );

    const ctrl = controllers[0]!;
    act(() => {
      ctrl.trigger('connect');
    });
    expect(screen.getByTestId('rt-status').textContent).toBe('connected');

    act(() => {
      ctrl.trigger(SOCKET_EVENTS.REALTIME_DISCONNECTED, { reason: 'account_deleted' });
    });

    expect(screen.getByTestId('rt-status').textContent).toBe('disconnected');
    expect(ctrl.socket.io?.opts?.reconnection).toBe(false);
    expect(ctrl.disconnectSpy).toHaveBeenCalled();
    expect(onDisconnectedSpy).toHaveBeenCalledWith({ reason: 'account_deleted' });
  });
});
