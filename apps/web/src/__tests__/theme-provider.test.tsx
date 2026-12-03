import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeAccountSync, ThemeProvider } from '@/components/theme/theme-provider';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { THEME_COOKIE_NAME, THEME_STORAGE_KEY } from '@/lib/theme';

describe('ThemeProvider & ThemeToggle', () => {
  let changeListeners: Array<(event: MediaQueryListEvent) => void> = [];
  let systemDark = false;

  beforeEach(() => {
    changeListeners = [];
    systemDark = false;
    window.localStorage.clear();
    document.cookie = `${THEME_COOKIE_NAME}=; Path=/; Max-Age=0`;
    document.documentElement.classList.remove('dark');
    document.documentElement.style.colorScheme = '';

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation(
        (query: string) =>
          ({
            matches: query.includes('dark') ? systemDark : false,
            media: query,
            onchange: null,
            addEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
              changeListeners.push(listener);
            },
            removeEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
              changeListeners = changeListeners.filter((l) => l !== listener);
            },
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
          }) as unknown as MediaQueryList,
      ),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists theme selection to localStorage, cookie, and html.dark without calling API when unauthenticated', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    render(
      <ThemeProvider>
        <ThemeToggle variant="segmented" />
      </ThemeProvider>,
    );

    const darkButton = screen.getByRole('button', { name: 'Dark' });
    fireEvent.click(darkButton);

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.cookie).toContain(`${THEME_COOKIE_NAME}=dark`);
    expect(darkButton).toHaveAttribute('aria-pressed', 'true');
    expect(fetchSpy).not.toHaveBeenCalled();

    const lightButton = screen.getByRole('button', { name: 'Light' });
    fireEvent.click(lightButton);

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(document.cookie).toContain(`${THEME_COOKIE_NAME}=light`);
  });

  it('responds live to OS prefers-color-scheme changes when in system mode', () => {
    render(
      <ThemeProvider>
        <ThemeToggle variant="segmented" />
      </ThemeProvider>,
    );

    expect(document.documentElement.classList.contains('dark')).toBe(false);

    act(() => {
      systemDark = true;
      for (const listener of changeListeners) {
        listener({ matches: true } as MediaQueryListEvent);
      }
    });

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('adopts account theme on fresh session and syncs changes to PATCH /api/me/theme when authenticated', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ themePreference: 'light' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    render(
      <ThemeProvider>
        <ThemeAccountSync accountTheme="dark" />
        <ThemeToggle variant="segmented" />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    // User switches to Light -> calls PATCH /api/me/theme
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/me/theme',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ themePreference: 'light' }),
        }),
      );
    });
  });

  it('keeps local theme active gracefully if PATCH /api/me/theme rejects due to network failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network offline'));

    render(
      <ThemeProvider>
        <ThemeAccountSync accountTheme="system" />
        <ThemeToggle variant="segmented" />
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });
});
