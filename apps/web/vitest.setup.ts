import '@testing-library/jest-dom/vitest';
import * as React from 'react';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Bridge nextjs-toploader/app's CJS require('next/navigation') to Vite's ESM module graph
// so per-test vi.mock('next/navigation') hooks work across isolated component unit tests.
vi.mock('nextjs-toploader/app', async () => {
  const nextNavigation = await import('next/navigation');
  const { useTopLoader } = await import('nextjs-toploader');

  return {
    useRouter() {
      const router = nextNavigation.useRouter();
      let pathname = '';
      try {
        if (typeof nextNavigation.usePathname === 'function') {
          pathname = nextNavigation.usePathname() ?? '';
        }
      } catch {
        pathname = '';
      }
      const loader = useTopLoader();

      React.useEffect(() => {
        loader.done();
      }, [loader, pathname]);

      const push = React.useCallback(
        (href: string, options?: Parameters<typeof router.push>[1]) => {
          if (href !== pathname) {
            loader.start();
          }
          return options !== undefined
            ? router.push(href, options)
            : router.push(href);
        },
        [loader, pathname, router],
      );

      const replace = React.useCallback(
        (href: string, options?: Parameters<typeof router.replace>[1]) => {
          if (href !== pathname) {
            loader.start();
          }
          return options !== undefined
            ? router.replace(href, options)
            : router.replace(href);
        },
        [loader, pathname, router],
      );

      return { ...router, push, replace };
    },
  };
});

afterEach(() => {
  cleanup();
});
