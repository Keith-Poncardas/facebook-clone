import Link from 'next/link';
import NextTopLoader from 'nextjs-toploader';
import { useRouter } from 'nextjs-toploader/app';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let mockPathname = '/';
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockPrefetch = vi.fn();
const mockBack = vi.fn();
const mockForward = vi.fn();
const mockRefresh = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    prefetch: mockPrefetch,
    back: mockBack,
    forward: mockForward,
    refresh: mockRefresh,
  }),
}));

function TopLoaderHarness() {
  const router = useRouter();

  return (
    <>
      <NextTopLoader
        color="var(--primary)"
        height={3}
        showSpinner={false}
        shadow="0 0 10px var(--primary),0 0 5px var(--primary)"
        showForHashAnchor={false}
      />
      <Link href="/friends">Friends</Link>
      <a href="#main-content">Skip to main</a>
      <button type="button" onClick={() => router.push('/messages')}>
        Go Messages
      </button>
      <button type="button" onClick={() => router.replace('/auth/sign-in')}>
        Replace Sign In
      </button>
      <button type="button" onClick={() => router.push('/')}>
        Same Route
      </button>
    </>
  );
}

describe('Native nextjs-toploader integration (FIX-003)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockPathname = '/';
    window.history.replaceState(null, '', '/');
    vi.clearAllMocks();
    document.querySelectorAll('#nprogress').forEach((el) => el.remove());
  });

  afterEach(() => {
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    vi.useRealTimers();
    document.querySelectorAll('#nprogress').forEach((el) => el.remove());
  });

  it('starts progressive partial-width #nprogress .bar on internal Link click with no spinner or custom .bprogress markup', () => {
    const { rerender } = render(<TopLoaderHarness />);

    fireEvent.click(screen.getByRole('link', { name: 'Friends' }));

    const bar = document.querySelector<HTMLElement>('#nprogress .bar');
    expect(bar).toBeInTheDocument();
    expect(document.querySelector('#nprogress .spinner')).not.toBeInTheDocument();
    expect(document.querySelector('.bprogress')).not.toBeInTheDocument();

    // Verify progressive left-to-right transform (starts near -92%, NOT 0% full width)
    const initialTransform = bar?.style.transform ?? '';
    expect(initialTransform).toContain('translate3d(');
    expect(initialTransform).not.toContain('translate3d(0%');

    // Verify automatic crawl advances the bar further while page is loading
    act(() => {
      vi.advanceTimersByTime(450);
    });
    const crawledTransform = bar?.style.transform ?? '';
    expect(crawledTransform).not.toBe(initialTransform);

    // Route settles -> NProgress completes and removes #nprogress
    mockPathname = '/friends';
    window.history.replaceState(null, '', '/friends');
    rerender(<TopLoaderHarness />);

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(document.querySelector('#nprogress')).not.toBeInTheDocument();
  });

  it('triggers #nprogress .bar via nextjs-toploader/app useRouter on cross-page push/replace and skips same-route calls', () => {
    const { rerender } = render(<TopLoaderHarness />);

    // Same-route push does not trigger loader
    fireEvent.click(screen.getByRole('button', { name: 'Same Route' }));
    expect(mockPush).toHaveBeenCalledWith('/');
    expect(document.querySelector('#nprogress')).not.toBeInTheDocument();

    // Cross-page push triggers progressive loader
    fireEvent.click(screen.getByRole('button', { name: 'Go Messages' }));
    expect(mockPush).toHaveBeenCalledWith('/messages');
    expect(document.querySelector('#nprogress .bar')).toBeInTheDocument();

    // Route settles -> cleans up
    mockPathname = '/messages';
    rerender(<TopLoaderHarness />);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(document.querySelector('#nprogress')).not.toBeInTheDocument();

    // Cross-page replace also triggers loader
    fireEvent.click(screen.getByRole('button', { name: 'Replace Sign In' }));
    expect(mockReplace).toHaveBeenCalledWith('/auth/sign-in');
    expect(document.querySelector('#nprogress .bar')).toBeInTheDocument();
  });

  it('ignores hash-only anchor clicks when showForHashAnchor is false', () => {
    render(<TopLoaderHarness />);

    fireEvent.click(screen.getByRole('link', { name: 'Skip to main' }));
    expect(document.querySelector('#nprogress')).not.toBeInTheDocument();
  });
});
