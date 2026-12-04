import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Responsive AppShell & Zero-FOUC Light/Dark Theme E2E', () => {
  test('toggles Light/Dark on sign-in page (redirected from /) and persists across reloads without flash', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/', { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/auth\/sign-in$/);

    // Switch to Dark mode via header dropdown toggle
    await page.getByRole('button', { name: /toggle theme/i }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();

    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    // Reload and verify html.dark is already applied at DOMContentLoaded (zero FOUC)
    await page.reload({ waitUntil: 'domcontentloaded' });
    const hasDarkAtDomContentLoaded = await page.evaluate(() =>
      document.documentElement.classList.contains('dark'),
    );
    expect(hasDarkAtDomContentLoaded).toBe(true);

    await page.waitForLoadState('load');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    // Switch back to Light mode and verify persistence across reload
    await page.getByRole('button', { name: /toggle theme/i }).click();
    await page.getByRole('menuitemradio', { name: 'Light' }).click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    await page.reload({ waitUntil: 'domcontentloaded' });
    const hasDarkAfterLightReload = await page.evaluate(() =>
      document.documentElement.classList.contains('dark'),
    );
    expect(hasDarkAfterLightReload).toBe(false);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('renders mobile vs desktop AppShell without overflow and syncs theme into a new browser session', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octet = (parseInt(runId.slice(0, 2), 16) % 250) + 1;
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octet}` });

    const username = `e2e_${isMobile ? 'm' : 'd'}_${runId}`;
    const email = `${username}@example.com`;
    const password = 'E2eShellPassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Register a fresh account and enter root Newsfeed (/)
    await page.goto('/auth/sign-up', { waitUntil: 'load' });
    await page.getByLabel('Display name').fill('Shell Tester');
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /create account/i }).click();

    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
    await expect(page.getByRole('main')).toBeVisible();

    // Legacy /feed redirects authenticated users directly to /
    await page.goto('/feed', { waitUntil: 'load' });
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

    // 2. Verify zero horizontal overflow
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);

    // 3. Verify viewport-tailored navigation & touch target sizing
    if (isMobile) {
      await expect(page.getByTestId('mobile-bottom-nav')).toBeVisible();
      await expect(page.getByTestId('mobile-topbar')).toBeVisible();
      await expect(page.getByTestId('desktop-navbar')).toBeHidden();

      // Verify bottom nav touch targets meet >= 44px minimum height
      const menuButtonBox = await page
        .getByTestId('mobile-bottom-nav')
        .getByRole('button', { name: 'Menu' })
        .boundingBox();
      expect(menuButtonBox).not.toBeNull();
      expect(menuButtonBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(menuButtonBox?.width ?? 0).toBeGreaterThanOrEqual(44);

      // Open slide-out drawer, verify profile summary & switch to Dark mode
      await page
        .getByTestId('mobile-bottom-nav')
        .getByRole('button', { name: 'Menu' })
        .click();

      const drawer = page.getByTestId('mobile-menu-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer.getByText(`@${username}`)).toBeVisible();

      const themeSyncPromise = page.waitForResponse(
        (res) => res.url().includes('/api/me/theme') && res.request().method() === 'PATCH',
      );
      await drawer.getByRole('button', { name: 'Dark' }).click();
      const themeSyncRes = await themeSyncPromise;
      expect(themeSyncRes.status()).toBe(200);

      // Dismiss drawer via Escape
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
    } else {
      await expect(page.getByTestId('desktop-navbar')).toBeVisible();
      await expect(page.getByTestId('left-sidebar')).toBeVisible();
      await expect(page.getByTestId('right-sidebar')).toBeVisible();
      await expect(page.getByTestId('mobile-bottom-nav')).toBeHidden();

      // Switch to Dark mode via desktop navbar dropdown
      const themeSyncPromise = page.waitForResponse(
        (res) => res.url().includes('/api/me/theme') && res.request().method() === 'PATCH',
      );
      await page
        .getByTestId('desktop-navbar')
        .getByRole('button', { name: /toggle theme/i })
        .click();
      await page.getByRole('menuitemradio', { name: 'Dark' }).click();
      const themeSyncRes = await themeSyncPromise;
      expect(themeSyncRes.status()).toBe(200);
    }

    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    // 4. Reload current session -> verify zero FOUC
    await page.reload({ waitUntil: 'domcontentloaded' });
    const darkOnReload = await page.evaluate(() =>
      document.documentElement.classList.contains('dark'),
    );
    expect(darkOnReload).toBe(true);

    // 5. Open a brand-new browser context (empty storage & cookies), sign in, and verify Dark mode restores from DB
    const freshContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
    });
    const freshPage = await freshContext.newPage();

    try {
      await freshPage.goto('/auth/sign-in', { waitUntil: 'load' });
      await freshPage.getByLabel('Email').fill(email);
      await freshPage.getByLabel('Password').fill(password);
      await freshPage.getByRole('button', { name: /^sign in$/i }).click();

      await expect(freshPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
      await expect(freshPage.locator('html')).toHaveClass(/\bdark\b/);

      const persistedLocally = await freshPage.evaluate(() =>
        window.localStorage.getItem('sb_theme'),
      );
      expect(persistedLocally).toBe('dark');
    } finally {
      await freshContext.close();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
