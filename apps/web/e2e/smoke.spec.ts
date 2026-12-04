import { expect, test } from '@playwright/test';

test.describe('Foundation smoke tests', () => {
  test('redirects unauthenticated / cleanly to /auth/sign-in without console errors or horizontal overflow', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    const response = await page.goto('/', { waitUntil: 'load' });
    expect(response).not.toBeNull();
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/auth\/sign-in$/);

    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /check api health/i })).toHaveCount(0);

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('returns baseline security headers on /, /auth/sign-in, and /api/health', async ({
    request,
  }) => {
    const rootRedirect = await request.get('/', { maxRedirects: 0 });
    expect([307, 308]).toContain(rootRedirect.status());
    expect(rootRedirect.headers()['location']).toMatch(/\/auth\/sign-in$/);

    const rootHeaders = rootRedirect.headers();
    expect(rootHeaders['content-security-policy']).toContain("default-src 'self'");
    expect(rootHeaders['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(rootHeaders['x-frame-options']).toBe('DENY');
    expect(rootHeaders['x-content-type-options']).toBe('nosniff');
    expect(rootHeaders['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(rootHeaders['permissions-policy']).toContain('camera=()');

    for (const path of ['/auth/sign-in', '/api/health']) {
      const response = await request.get(path);
      expect(response.status()).toBe(200);

      const headers = response.headers();
      expect(headers['content-security-policy']).toContain("default-src 'self'");
      expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(headers['x-frame-options']).toBe('DENY');
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(headers['permissions-policy']).toContain('camera=()');
    }

    const healthResponse = await request.get('/api/health');
    const healthJson = (await healthResponse.json()) as {
      status: string;
      service: string;
      timestamp: string;
    };
    expect(healthJson.status).toBe('ok');
    expect(healthJson.service).toBe('web');
  });
});
