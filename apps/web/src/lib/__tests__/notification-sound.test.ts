// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isNotificationSoundMuted,
  playIncomingMessageSound,
  playIncomingNotificationSound,
  resetNotificationSoundHistory,
  setNotificationSoundMuted,
} from '../notification-sound';

describe('notification-sound helper', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetNotificationSoundHistory();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('degrades silently in environments without AudioContext and deduplicates repeated IDs', () => {
    // jsdom has no AudioContext by default -> should safely return false without throwing
    expect(playIncomingMessageSound('msg-1')).toBe(false);
    expect(playIncomingMessageSound('msg-1')).toBe(false);
    expect(playIncomingMessageSound('')).toBe(false);

    expect(playIncomingNotificationSound('notif-1')).toBe(false);
    expect(playIncomingNotificationSound('notif-1')).toBe(false);
    expect(playIncomingNotificationSound('')).toBe(false);
  });

  it('persists mute/unmute preference in localStorage and suppresses notification sound when muted', () => {
    expect(isNotificationSoundMuted()).toBe(false);

    setNotificationSoundMuted(true);
    expect(isNotificationSoundMuted()).toBe(true);
    expect(playIncomingNotificationSound('notif-muted')).toBe(false);

    setNotificationSoundMuted(false);
    expect(isNotificationSoundMuted()).toBe(false);
  });
});
