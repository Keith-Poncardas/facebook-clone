import { expect, test } from '@playwright/test';

test.describe('Authentication & protected routes E2E', () => {
  test('renders /auth/sign-in and /auth/sign-up cleanly without overflow and with noindex metadata', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    for (const route of ['/auth/sign-in', '/auth/sign-up']) {
      const response = await page.goto(route, { waitUntil: 'load' });
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('main')).toBeVisible();

      const robotsMeta = await page
        .locator('meta[name="robots"]')
        .first()
        .getAttribute('content');
      expect(robotsMeta).toContain('noindex');

      const hasHorizontalOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasHorizontalOverflow).toBe(false);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('redirects unauthenticated /, legacy /feed, and protected routes properly and returns 401 on /api/me', async ({
    page,
    request,
  }) => {
    await page.goto('/', { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/auth\/sign-in$/);

    const legacyFeedRes = await request.get('/feed', { maxRedirects: 0 });
    expect(legacyFeedRes.status()).toBe(308);
    expect(legacyFeedRes.headers()['location']).toMatch(/^\/$|^https?:\/\/[^/]+\/$/);

    await page.goto('/feed', { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/auth\/sign-in$/);

    await page.goto('/messages', { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/auth\/sign-in\?callbackUrl=%2Fmessages$/);

    const meRes = await request.get('/api/me');
    expect(meRes.status()).toBe(401);
    expect(meRes.headers()['cache-control']).toBe('no-store');
    const body = (await meRes.json()) as { error: { code: string } };
    expect(body.error.code).toBe('UNAUTHORIZED');
  });
});
