import { expect, test } from '@playwright/test';

test.describe('Native nextjs-toploader Progressive Bar (FIX-003)', () => {
  test('renders realistic left-to-right progressive crawl (partial width, not full width) and clears cleanly across Light & Dark themes', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    let releaseSignUp!: () => void;
    const signUpHold = new Promise<void>((resolve) => {
      releaseSignUp = resolve;
    });

    await page.route('**/auth/sign-up*', async (route) => {
      const headers = route.request().headers();
      if ('rsc' in headers || route.request().url().includes('_rsc=')) {
        await signUpHold;
      }
      await route.continue();
    });

    await page.goto('/auth/sign-in', { waitUntil: 'load' });
    await expect(page.locator('#nprogress')).toHaveCount(0);

    // Click internal Next.js <Link> to /auth/sign-up
    await page.getByRole('link', { name: /create one/i }).click();

    const bar = page.locator('#nprogress .bar');
    await expect(bar).toBeVisible({ timeout: 5_000 });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const barEl = document.querySelector<HTMLElement>('#nprogress .bar');
            return barEl ? barEl.getBoundingClientRect().right : 0;
          }),
        { timeout: 3_000 },
      )
      .toBeGreaterThan(0);

    // Confirm realistic partial-width progressive crawl (NOT full-width overlay, no spinner, no .bprogress)
    const initialMetrics = await page.evaluate(() => {
      const barEl = document.querySelector<HTMLElement>('#nprogress .bar');
      const spinnerEl = document.querySelector('#nprogress .spinner');
      const customBProgress = document.querySelector('.bprogress');
      if (!barEl) return null;
      const rect = barEl.getBoundingClientRect();
      const style = window.getComputedStyle(barEl);
      return {
        position: style.position,
        top: style.top,
        height: style.height,
        right: rect.right,
        viewportWidth: window.innerWidth,
        hasSpinner: Boolean(spinnerEl),
        hasCustomBProgress: Boolean(customBProgress),
        backgroundColor: style.backgroundColor,
      };
    });

    expect(initialMetrics).not.toBeNull();
    expect(initialMetrics?.position).toBe('fixed');
    expect(initialMetrics?.top).toBe('0px');
    expect(initialMetrics?.height).toBe('3px');
    expect(initialMetrics?.hasSpinner).toBe(false);
    expect(initialMetrics?.hasCustomBProgress).toBe(false);
    expect(initialMetrics?.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(initialMetrics?.right ?? 0).toBeGreaterThan(0);
    expect(initialMetrics?.right ?? Number.POSITIVE_INFINITY).toBeLessThan(
      (initialMetrics?.viewportWidth ?? 0) * 0.95,
    );

    // Wait briefly and confirm the bar progressively crawls further to the right while still loading
    await page.waitForTimeout(450);
    const crawledRight = await page.evaluate(() => {
      const barEl = document.querySelector<HTMLElement>('#nprogress .bar');
      return barEl ? barEl.getBoundingClientRect().right : 0;
    });
    expect(crawledRight).toBeGreaterThan(initialMetrics?.right ?? 0);

    // Release navigation and verify clean completion/removal
    releaseSignUp();
    await expect(page).toHaveURL(/\/auth\/sign-up$/);
    await expect(page.locator('#nprogress')).toHaveCount(0, { timeout: 5_000 });

    // Switch to Dark mode and verify reverse navigation also crawls cleanly and clears
    await page.getByRole('button', { name: /toggle theme/i }).click();
    await page.getByRole('menuitemradio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    let releaseSignIn!: () => void;
    const signInHold = new Promise<void>((resolve) => {
      releaseSignIn = resolve;
    });

    await page.route('**/auth/sign-in*', async (route) => {
      const headers = route.request().headers();
      if ('rsc' in headers || route.request().url().includes('_rsc=')) {
        await signInHold;
      }
      await route.continue();
    });

    await page.getByRole('link', { name: /sign in/i }).click();
    await expect(bar).toBeVisible({ timeout: 5_000 });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const barEl = document.querySelector<HTMLElement>('#nprogress .bar');
            return barEl ? barEl.getBoundingClientRect().right : 0;
          }),
        { timeout: 3_000 },
      )
      .toBeGreaterThan(0);

    const darkMetrics = await page.evaluate(() => {
      const barEl = document.querySelector<HTMLElement>('#nprogress .bar');
      if (!barEl) return null;
      return {
        right: barEl.getBoundingClientRect().right,
        viewportWidth: window.innerWidth,
      };
    });
    expect(darkMetrics?.right ?? 0).toBeGreaterThan(0);
    expect(darkMetrics?.right ?? Number.POSITIVE_INFINITY).toBeLessThan(
      (darkMetrics?.viewportWidth ?? 0) * 0.95,
    );

    releaseSignIn();
    await expect(page).toHaveURL(/\/auth\/sign-in$/);
    await expect(page.locator('#nprogress')).toHaveCount(0, { timeout: 5_000 });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('does not trigger top loader on hash-only anchor clicks', async ({ page }) => {
    await page.goto('/auth/sign-in', { waitUntil: 'load' });

    await page.evaluate(() => {
      const hashLink = document.createElement('a');
      hashLink.href = '#form-section';
      hashLink.textContent = 'Jump Hash';
      hashLink.dataset.testid = 'e2e-hash-link';
      document.body.appendChild(hashLink);
    });

    await page.getByTestId('e2e-hash-link').click();
    await page.waitForTimeout(250);
    await expect(page.locator('#nprogress')).toHaveCount(0);
  });
});
