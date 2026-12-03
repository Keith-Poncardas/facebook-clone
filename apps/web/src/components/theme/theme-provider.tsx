'use client';

import * as React from 'react';
import { type ThemePreference } from '@repo/shared';
import {
  applyResolvedThemeToDocument,
  getSystemPrefersDark,
  parseThemePreference,
  readClientStoredTheme,
  type ResolvedTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  writeClientStoredTheme,
} from '@/lib/theme';

export interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  mounted: boolean;
  isSyncing: boolean;
  setTheme: (next: ThemePreference) => void;
  syncAccountTheme: (accountTheme: ThemePreference) => void;
  setAccountSyncEnabled: (enabled: boolean) => void;
}

interface ThemeSnapshot {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  mounted: boolean;
}

const SERVER_SNAPSHOTS: Record<ThemePreference, ThemeSnapshot> = {
  system: { theme: 'system', resolvedTheme: 'light', mounted: false },
  light: { theme: 'light', resolvedTheme: 'light', mounted: false },
  dark: { theme: 'dark', resolvedTheme: 'dark', mounted: false },
};

const storeListeners = new Set<() => void>();
let cachedClientSnapshot: ThemeSnapshot | null = null;
let cachedDefaultTheme: ThemePreference | null = null;

function notifyThemeStore(): void {
  cachedClientSnapshot = null;
  for (const listener of storeListeners) {
    listener();
  }
}

function getClientThemeSnapshot(defaultTheme: ThemePreference): ThemeSnapshot {
  const preference = readClientStoredTheme() ?? defaultTheme;
  const resolved = resolveTheme(preference, getSystemPrefersDark());

  if (
    cachedClientSnapshot &&
    cachedDefaultTheme === defaultTheme &&
    cachedClientSnapshot.theme === preference &&
    cachedClientSnapshot.resolvedTheme === resolved
  ) {
    return cachedClientSnapshot;
  }

  cachedDefaultTheme = defaultTheme;
  cachedClientSnapshot = {
    theme: preference,
    resolvedTheme: resolved,
    mounted: true,
  };
  return cachedClientSnapshot;
}

function subscribeThemeStore(listener: () => void): () => void {
  storeListeners.add(listener);

  let cleanupMedia: (() => void) | undefined;
  let cleanupStorage: (() => void) | undefined;

  if (typeof window !== 'undefined') {
    if (typeof window.matchMedia === 'function') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const handleMediaChange = (event: MediaQueryListEvent) => {
        const pref = readClientStoredTheme() ?? cachedDefaultTheme ?? 'system';
        if (pref === 'system') {
          applyResolvedThemeToDocument(resolveTheme('system', event.matches));
        }
        notifyThemeStore();
      };

      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange);
        cleanupMedia = () => mediaQuery.removeEventListener('change', handleMediaChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(handleMediaChange);
        cleanupMedia = () => mediaQuery.removeListener(handleMediaChange);
      }
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === THEME_STORAGE_KEY) {
        notifyThemeStore();
      }
    };
    window.addEventListener('storage', handleStorage);
    cleanupStorage = () => window.removeEventListener('storage', handleStorage);
  }

  return () => {
    storeListeners.delete(listener);
    cleanupMedia?.();
    cleanupStorage?.();
  };
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: ThemePreference;
}

export function ThemeProvider({ children, defaultTheme = 'system' }: ThemeProviderProps) {
  const snapshot = React.useSyncExternalStore(
    subscribeThemeStore,
    () => getClientThemeSnapshot(defaultTheme),
    () => SERVER_SNAPSHOTS[defaultTheme],
  );

  const [isSyncing, setIsSyncing] = React.useState(false);
  const accountSyncEnabledRef = React.useRef(false);
  const syncRequestCounterRef = React.useRef(0);

  // Pure DOM synchronization side effect (no setState inside effect)
  React.useEffect(() => {
    if (!snapshot.mounted) {
      return;
    }
    applyResolvedThemeToDocument(snapshot.resolvedTheme);
  }, [snapshot.mounted, snapshot.resolvedTheme]);

  const setAccountSyncEnabled = React.useCallback((enabled: boolean) => {
    accountSyncEnabledRef.current = enabled;
  }, []);

  const syncAccountTheme = React.useCallback((accountTheme: ThemePreference) => {
    const valid = parseThemePreference(accountTheme);
    if (!valid) {
      return;
    }

    // Only adopt server preference automatically when this browser has no local override yet
    const existingLocal = readClientStoredTheme();
    if (existingLocal === null) {
      writeClientStoredTheme(valid);
      applyResolvedThemeToDocument(resolveTheme(valid, getSystemPrefersDark()));
      notifyThemeStore();
    }
  }, []);

  const setTheme = React.useCallback((next: ThemePreference) => {
    const valid = parseThemePreference(next);
    if (!valid) {
      return;
    }

    writeClientStoredTheme(valid);
    applyResolvedThemeToDocument(resolveTheme(valid, getSystemPrefersDark()));
    notifyThemeStore();

    if (!accountSyncEnabledRef.current) {
      return;
    }

    const requestId = ++syncRequestCounterRef.current;
    setIsSyncing(true);

    void fetch('/api/me/theme', {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ themePreference: valid }),
    })
      .catch(() => {
        // Offline or transient network error: keep local UI preference active
      })
      .finally(() => {
        if (syncRequestCounterRef.current === requestId) {
          setIsSyncing(false);
        }
      });
  }, []);

  const value = React.useMemo<ThemeContextValue>(
    () => ({
      theme: snapshot.theme,
      resolvedTheme: snapshot.resolvedTheme,
      mounted: snapshot.mounted,
      isSyncing,
      setTheme,
      syncAccountTheme,
      setAccountSyncEnabled,
    }),
    [
      snapshot.theme,
      snapshot.resolvedTheme,
      snapshot.mounted,
      isSyncing,
      setTheme,
      syncAccountTheme,
      setAccountSyncEnabled,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider.');
  }
  return ctx;
}

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/**
 * Registers authenticated theme sync with ThemeProvider and synchronizes
 * users.theme_preference before browser paint when a fresh browser session
 * has no localStorage/cookie preference yet.
 */
export function ThemeAccountSync({ accountTheme }: { accountTheme: ThemePreference }) {
  const { setAccountSyncEnabled, syncAccountTheme } = useTheme();

  useIsomorphicLayoutEffect(() => {
    setAccountSyncEnabled(true);
    syncAccountTheme(accountTheme);

    return () => {
      setAccountSyncEnabled(false);
    };
  }, [accountTheme, setAccountSyncEnabled, syncAccountTheme]);

  return null;
}
