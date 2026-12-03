/**
 * Zero-dependency Web Audio API notification sounds for Messenger chat and Social Notifications.
 * - Deduplicates by event ID across realtime channels so each message/notification chimes at most once.
 * - Provides a localStorage-persisted mute preference for social notification sounds.
 * - Unlocks cleanly on first user interaction and degrades silently when audio is unsupported
 *   (SSR, jsdom) or blocked by browser autoplay policies.
 */

const MAX_RECENT_IDS = 200;
const NOTIFICATION_SOUND_MUTED_KEY = 'socialbook:notif-sound-muted';
const NOTIFICATION_SOUND_PREF_EVENT = 'socialbook:notif-sound-pref-changed';

let sharedAudioContext: AudioContext | null = null;
let unlockListenersBound = false;
const playedEventIds = new Set<string>();

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioContext) {
    return sharedAudioContext;
  }
  const AudioCtx = getAudioContextConstructor();
  if (!AudioCtx) {
    return null;
  }
  try {
    sharedAudioContext = new AudioCtx();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

export function primeNotificationAudio(): void {
  if (typeof window === 'undefined' || unlockListenersBound) {
    return;
  }
  unlockListenersBound = true;

  const unlock = () => {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };

  window.addEventListener('pointerdown', unlock, { passive: true, once: true });
  window.addEventListener('keydown', unlock, { passive: true, once: true });
}

export function isNotificationSoundMuted(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage.getItem(NOTIFICATION_SOUND_MUTED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setNotificationSoundMuted(muted: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(NOTIFICATION_SOUND_MUTED_KEY, muted ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  if (!muted) {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  }
  window.dispatchEvent(new Event(NOTIFICATION_SOUND_PREF_EVENT));
}

export function subscribeNotificationSoundMuted(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === NOTIFICATION_SOUND_MUTED_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener(NOTIFICATION_SOUND_PREF_EVENT, onStoreChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(NOTIFICATION_SOUND_PREF_EVENT, onStoreChange);
    window.removeEventListener('storage', onStorage);
  };
}

function rememberPlayedId(scopedId: string): boolean {
  if (playedEventIds.has(scopedId)) {
    return false;
  }
  if (playedEventIds.size >= MAX_RECENT_IDS) {
    const oldest = playedEventIds.values().next().value;
    if (oldest !== undefined) {
      playedEventIds.delete(oldest);
    }
  }
  playedEventIds.add(scopedId);
  return true;
}

/**
 * Plays a subtle, crisp two-tone Messenger-like "pop" chime for an incoming chat message.
 * Returns `true` if synthesis was scheduled, `false` if deduplicated or unavailable.
 */
export function playIncomingMessageSound(messageId: string): boolean {
  if (!messageId || !rememberPlayedId(`msg:${messageId}`)) {
    return false;
  }

  const ctx = getOrCreateAudioContext();
  if (!ctx) {
    return false;
  }

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    if (ctx.state !== 'running') {
      return false;
    }

    const now = ctx.currentTime;

    // Note 1: soft rounded pop (G5 -> C6 quick upward lift, classic Messenger feel)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(784, now);
    osc1.frequency.exponentialRampToValueAtTime(1046.5, now + 0.065);

    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.exponentialRampToValueAtTime(0.11, now + 0.012);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.115);

    // Note 2: gentle harmonic sparkle (E6) staggered 55ms later
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(1318.5, now + 0.055);

    gain2.gain.setValueAtTime(0.0001, now + 0.055);
    gain2.gain.exponentialRampToValueAtTime(0.06, now + 0.07);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.055);
    osc2.stop(now + 0.185);

    return true;
  } catch {
    return false;
  }
}

/**
 * Plays a warm, Facebook-inspired soft notification pop/chime for incoming social notifications
 * (distinct from Messenger's chat pop). Respects the user's mute preference.
 */
export function playIncomingNotificationSound(notificationId: string): boolean {
  if (!notificationId || isNotificationSoundMuted() || !rememberPlayedId(`notif:${notificationId}`)) {
    return false;
  }

  const ctx = getOrCreateAudioContext();
  if (!ctx) {
    return false;
  }

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    if (ctx.state !== 'running') {
      return false;
    }

    const now = ctx.currentTime;

    // Tone 1: warm Facebook-style soft drop (F5 -> A5 gentle upward pop)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(698.46, now);
    osc1.frequency.exponentialRampToValueAtTime(880, now + 0.07);

    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.exponentialRampToValueAtTime(0.09, now + 0.014);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + 0.125);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.13);

    // Tone 2: soft crystalline chime (C6) staggered 70ms later for a clear bell finish
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1046.5, now + 0.07);

    gain2.gain.setValueAtTime(0.0001, now + 0.07);
    gain2.gain.exponentialRampToValueAtTime(0.075, now + 0.085);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.07);
    osc2.stop(now + 0.26);

    return true;
  } catch {
    return false;
  }
}

/** Test-only helper to clear the played sound deduplication cache. */
export function resetNotificationSoundHistory(): void {
  playedEventIds.clear();
}
