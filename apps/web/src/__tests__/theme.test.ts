import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBadgeCount, isNavItemActive } from '@/components/layout/nav-items';
import {
  buildAccountThemeSyncScript,
  buildThemeBootScript,
  parseThemePreference,
  readThemeFromCookie,
  resolveTheme,
  serializeThemeCookie,
  THEME_COOKIE_NAME,
  THEME_STORAGE_KEY,
} from '@/lib/theme';

describe('theme utilities & nav helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = `${THEME_COOKIE_NAME}=; Path=/; Max-Age=0`;
    document.documentElement.classList.remove('dark');
    document.documentElement.style.colorScheme = '';
  });

  it('parses valid theme preferences and rejects arbitrary values', () => {
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('purple')).toBeNull();
    expect(parseThemePreference(null)).toBeNull();
    expect(parseThemePreference(123)).toBeNull();
  });

  it('resolves light, dark, and system preferences accurately', () => {
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });

  it('reads and serializes sb_theme cookies safely', () => {
    expect(readThemeFromCookie(`foo=bar; ${THEME_COOKIE_NAME}=dark; baz=1`)).toBe('dark');
    expect(readThemeFromCookie(`${THEME_COOKIE_NAME}=invalid`)).toBeNull();
    expect(readThemeFromCookie('')).toBeNull();

    expect(serializeThemeCookie('dark', false)).toBe(
      `${THEME_COOKIE_NAME}=dark; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
    expect(serializeThemeCookie('light', true)).toBe(
      `${THEME_COOKIE_NAME}=light; Path=/; Max-Age=31536000; SameSite=Lax; Secure`,
    );
  });

  it('executes static pre-hydration boot script from localStorage, cookie fallback, and system fallback', () => {
    const script = buildThemeBootScript();
    expect(script).toContain(THEME_STORAGE_KEY);

    // 1. localStorage dark takes precedence
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    new Function(script)();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');

    // 2. Corrupted localStorage falls back to cookie
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon-rainbow');
    document.cookie = `${THEME_COOKIE_NAME}=light; Path=/`;
    new Function(script)();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');

    // 3. Empty storage & cookie falls back to prefers-color-scheme: dark
    window.localStorage.clear();
    document.cookie = `${THEME_COOKIE_NAME}=; Path=/; Max-Age=0`;
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(
        () =>
          ({
            matches: true,
            media: '(prefers-color-scheme: dark)',
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
          }) as unknown as MediaQueryList,
      ),
    });
    new Function(script)();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('applies account theme sync script only when local browser storage/cookie is empty', () => {
    const darkSyncScript = buildAccountThemeSyncScript('dark');
    new Function(darkSyncScript)();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    // If user already chose light locally, account sync script must NOT overwrite it
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    document.documentElement.classList.remove('dark');
    new Function(darkSyncScript)();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('matches active navigation paths and formats unread badges safely', () => {
    expect(isNavItemActive('/', '/')).toBe(true);
    expect(isNavItemActive('/friends', '/')).toBe(false);
    expect(isNavItemActive('/messages/123', '/')).toBe(false);
    expect(isNavItemActive('/messages/123', '/messages')).toBe(true);
    expect(isNavItemActive('/friends-extra', '/friends')).toBe(false);
    expect(isNavItemActive(null, '/')).toBe(false);

    expect(formatBadgeCount(0)).toBeNull();
    expect(formatBadgeCount(-5)).toBeNull();
    expect(formatBadgeCount(7)).toBe('7');
    expect(formatBadgeCount(99)).toBe('99');
    expect(formatBadgeCount(142)).toBe('99+');
  });
});
