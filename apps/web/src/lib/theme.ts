import { type ThemePreference } from '@repo/shared';

export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'sb_theme' as const;
export const THEME_COOKIE_NAME = 'sb_theme' as const;
export const THEME_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365; // 1 year

export function parseThemePreference(value: unknown): ThemePreference | null {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value;
  }
  return null;
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'dark') {
    return 'dark';
  }
  if (preference === 'light') {
    return 'light';
  }
  return systemPrefersDark ? 'dark' : 'light';
}

export function readThemeFromCookie(cookieString: string): ThemePreference | null {
  if (!cookieString) {
    return null;
  }

  const pairs = cookieString.split(';');
  for (const pair of pairs) {
    const trimmed = pair.trim();
    if (!trimmed.startsWith(`${THEME_COOKIE_NAME}=`)) {
      continue;
    }
    const rawValue = trimmed.slice(THEME_COOKIE_NAME.length + 1);
    try {
      return parseThemePreference(decodeURIComponent(rawValue));
    } catch {
      return parseThemePreference(rawValue);
    }
  }

  return null;
}

export function serializeThemeCookie(preference: ThemePreference, isHttps: boolean): string {
  const attributes = [
    `${THEME_COOKIE_NAME}=${preference}`,
    'Path=/',
    `Max-Age=${THEME_COOKIE_MAX_AGE_SECONDS}`,
    'SameSite=Lax',
  ];

  if (isHttps) {
    attributes.push('Secure');
  }

  return attributes.join('; ');
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function readClientStoredTheme(): ThemePreference | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    const fromStorage = parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
    if (fromStorage) {
      return fromStorage;
    }
  } catch {
    // Ignore restricted/private-browsing storage access errors
  }

  if (typeof document !== 'undefined') {
    return readThemeFromCookie(document.cookie);
  }

  return null;
}

export function writeClientStoredTheme(preference: ThemePreference): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  if (typeof document !== 'undefined') {
    const isHttps = typeof window !== 'undefined' && window.location.protocol === 'https:';
    document.cookie = serializeThemeCookie(preference, isHttps);
  }
}

export function applyResolvedThemeToDocument(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
}

/**
 * Static, constant pre-hydration boot script injected into RootLayout <head>.
 * Contains zero user interpolation so it remains strictly XSS-safe and CSP-compatible.
 */
const THEME_BOOT_SCRIPT = `(function(){try{var k='${THEME_STORAGE_KEY}';var v=null;try{v=window.localStorage.getItem(k);}catch(e){}if(v!=='light'&&v!=='dark'&&v!=='system'){var m=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE_NAME}=(light|dark|system)(?:;|$)/);v=m?m[1]:'system';}var d=v==='dark'||(v==='system'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';}catch(e){}})();`;

export function buildThemeBootScript(): string {
  return THEME_BOOT_SCRIPT;
}

function makeAccountThemeSyncScript(literalTheme: ThemePreference): string {
  return `(function(){try{var k='${THEME_STORAGE_KEY}';var s=null;try{s=window.localStorage.getItem(k);}catch(e){}var m=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE_NAME}=(light|dark|system)(?:;|$)/);if(s==='light'||s==='dark'||s==='system'||m){return;}var v='${literalTheme}';try{window.localStorage.setItem(k,v);}catch(e){}var sec=window.location.protocol==='https:'?'; Secure':'';document.cookie='${THEME_COOKIE_NAME}='+v+'; Path=/; Max-Age=${THEME_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax'+sec;var d=v==='dark'||(v==='system'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',d);r.style.colorScheme=d?'dark':'light';}catch(e){}})();`;
}

const ACCOUNT_THEME_SYNC_SCRIPTS: Record<ThemePreference, string> = {
  light: makeAccountThemeSyncScript('light'),
  dark: makeAccountThemeSyncScript('dark'),
  system: makeAccountThemeSyncScript('system'),
};

/**
 * Returns a strictly allowlisted pre-paint sync snippet for authenticated pages
 * so a fresh browser session with empty localStorage/cookie adopts users.theme_preference
 * without a light/dark flash.
 */
export function buildAccountThemeSyncScript(accountTheme: ThemePreference): string {
  const safe = parseThemePreference(accountTheme) ?? 'system';
  return ACCOUNT_THEME_SYNC_SCRIPTS[safe];
}
