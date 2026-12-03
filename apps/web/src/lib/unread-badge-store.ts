/**
 * Lightweight client-side badge & realtime-arrival cache scoped by `userId`.
 *
 * Bridges SPA route transitions where `AppShell` re-mounts per page so that:
 * 1. Optimistic or freshly confirmed read mutations (e.g. clicking an unread
 *    notification or opening a conversation right before navigating away)
 *    never flash back to a stale SSR badge count.
 * 2. Navigating to `/notifications` or `/messages` right after a live Socket.IO
 *    event arrived lets the destination view detect and reconcile any race.
 */

export type UnreadBadgeKind = 'notifications' | 'messages';

interface BadgeHoldEntry {
  count: number;
  holdUntil: number;
}

interface UnreadBadgeStoreState {
  userId: string | null;
  notifications: BadgeHoldEntry | null;
  messages: BadgeHoldEntry | null;
  lastRealtimeNotificationAt: number;
  lastRealtimeMessageAt: number;
}

const DEFAULT_OPTIMISTIC_HOLD_MS = 5_000;
const DEFAULT_AUTHORITATIVE_HOLD_MS = 2_000;
const DEFAULT_REALTIME_WINDOW_MS = 15_000;

let store: UnreadBadgeStoreState = {
  userId: null,
  notifications: null,
  messages: null,
  lastRealtimeNotificationAt: 0,
  lastRealtimeMessageAt: 0,
};

function ensureUserScope(userId?: string | null): void {
  if (!userId) {
    return;
  }
  if (store.userId !== null && store.userId !== userId) {
    store = {
      userId,
      notifications: null,
      messages: null,
      lastRealtimeNotificationAt: 0,
      lastRealtimeMessageAt: 0,
    };
    return;
  }
  store.userId = userId;
}

function normalizeCount(count: number): number {
  if (!Number.isFinite(count)) {
    return 0;
  }
  return Math.max(0, Math.floor(count));
}

export function setUnreadBadgeStoreUser(userId: string): void {
  ensureUserScope(userId);
}

export function recordOptimisticUnreadCount(
  kind: UnreadBadgeKind,
  count: number,
  options: { userId?: string | null; holdMs?: number; nowMs?: number } = {},
): void {
  ensureUserScope(options.userId);
  const now = options.nowMs ?? Date.now();
  const holdMs = options.holdMs ?? DEFAULT_OPTIMISTIC_HOLD_MS;
  store[kind] = {
    count: normalizeCount(count),
    holdUntil: now + holdMs,
  };
}

export function recordAuthoritativeUnreadCount(
  kind: UnreadBadgeKind,
  count: number,
  options: { userId?: string | null; holdMs?: number; nowMs?: number } = {},
): void {
  ensureUserScope(options.userId);
  const now = options.nowMs ?? Date.now();
  const holdMs = options.holdMs ?? DEFAULT_AUTHORITATIVE_HOLD_MS;
  store[kind] = {
    count: normalizeCount(count),
    holdUntil: now + holdMs,
  };
}

export function recordRealtimeUnreadArrival(
  kind: UnreadBadgeKind,
  options: { userId?: string | null; count?: number; nowMs?: number } = {},
): void {
  ensureUserScope(options.userId);
  const now = options.nowMs ?? Date.now();
  if (kind === 'notifications') {
    store.lastRealtimeNotificationAt = now;
  } else {
    store.lastRealtimeMessageAt = now;
  }
  if (typeof options.count === 'number' && Number.isFinite(options.count)) {
    store[kind] = {
      count: normalizeCount(options.count),
      holdUntil: now + DEFAULT_AUTHORITATIVE_HOLD_MS,
    };
  }
}

export function resolveInitialUnreadBadgeCount(
  kind: UnreadBadgeKind,
  userId: string,
  ssrCount: number,
  nowMs = Date.now(),
): number {
  ensureUserScope(userId);
  const entry = store[kind];
  if (entry && nowMs < entry.holdUntil) {
    return entry.count;
  }
  return normalizeCount(ssrCount);
}

export function consumeRecentRealtimeArrival(
  kind: UnreadBadgeKind,
  options: { userId?: string | null; windowMs?: number; nowMs?: number } = {},
): boolean {
  if (options.userId && store.userId && store.userId !== options.userId) {
    return false;
  }
  const now = options.nowMs ?? Date.now();
  const windowMs = options.windowMs ?? DEFAULT_REALTIME_WINDOW_MS;
  const lastAt =
    kind === 'notifications' ? store.lastRealtimeNotificationAt : store.lastRealtimeMessageAt;

  if (lastAt > 0 && now - lastAt <= windowMs) {
    if (kind === 'notifications') {
      store.lastRealtimeNotificationAt = 0;
    } else {
      store.lastRealtimeMessageAt = 0;
    }
    return true;
  }
  return false;
}

export function resetUnreadBadgeStore(): void {
  store = {
    userId: null,
    notifications: null,
    messages: null,
    lastRealtimeNotificationAt: 0,
    lastRealtimeMessageAt: 0,
  };
}
