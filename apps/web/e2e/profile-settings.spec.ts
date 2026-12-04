import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('User Profiles, Settings & Account Deletion E2E', () => {
  test('renders safe public /u/[username], updates profile/username with cooldown, and executes hybrid account deletion', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octet = (parseInt(runId.slice(0, 2), 16) % 250) + 1;
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `203.0.113.${octet}` });

    const initialUsername = `p2s4_${isMobile ? 'm' : 'd'}_${runId}`;
    const renamedUsername = `p2s4n_${isMobile ? 'm' : 'd'}_${runId}`;
    const email = `${initialUsername}@example.com`;
    const password = 'ProfileE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Register user
    await page.goto('/auth/sign-up', { waitUntil: 'load' });
    await page.getByLabel('Display name').fill('Profile Tester');
    await page.getByLabel('Username').fill(initialUsername);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /create account/i }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

    // 2. Visit /u/[username] in a fresh unauthenticated context and assert zero email leakage
    const publicContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
    });
    const publicPage = await publicContext.newPage();
    try {
      const publicRes = await publicPage.goto(`/u/${initialUsername}`, { waitUntil: 'load' });
      expect(publicRes?.status()).toBe(200);
      await expect(publicPage.getByRole('heading', { level: 1, name: 'Profile Tester' })).toBeVisible();
      await expect(
        publicPage.getByText(`@${initialUsername}`, { exact: true }),
      ).toBeVisible();

      const rawHtml = await publicPage.content();
      expect(rawHtml).not.toContain(email);

      const hasPublicOverflow = await publicPage.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasPublicOverflow).toBe(false);

      const publicApiRes = await publicContext.request.get(`/api/users/${initialUsername}`);
      expect(publicApiRes.status()).toBe(200);
      const publicApiText = await publicApiRes.text();
      expect(publicApiText).not.toContain(email);
    } finally {
      await publicContext.close();
    }

    // 3. Visit /settings, verify noindex & zero overflow, update name, username, and bio
    const settingsRes = await page.goto('/settings', { waitUntil: 'load' });
    expect(settingsRes?.status()).toBe(200);

    const robotsMeta = await page.locator('meta[name="robots"]').first().getAttribute('content');
    expect(robotsMeta).toContain('noindex');

    const hasSettingsOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasSettingsOverflow).toBe(false);

    await page.getByLabel('Display name').fill('Profile Updated');
    await page.getByLabel('Username').fill(renamedUsername);
    await page.getByLabel('Bio').fill('Building SocialBook in Phase 2.');

    const profileSavePromise = page.waitForResponse(
      (res) => res.url().includes('/api/me/profile') && res.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: /save profile/i }).click();
    const profileSaveRes = await profileSavePromise;
    expect(profileSaveRes.status()).toBe(200);

    // Username input is now locked with 30-day cooldown notice
    await expect(page.getByLabel('Username')).toBeDisabled();
    await expect(page.getByText(/once every 30 days/i)).toBeVisible();

    // Old /u/[initialUsername] returns 404, new /u/[renamedUsername] returns 200
    const oldProfileRes = await page.request.get(`/api/users/${initialUsername}`);
    expect(oldProfileRes.status()).toBe(404);

    const newProfileRes = await page.goto(`/u/${renamedUsername}`, { waitUntil: 'load' });
    expect(newProfileRes?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Profile Updated' })).toBeVisible();
    await expect(page.getByText('Building SocialBook in Phase 2.')).toBeVisible();

    // 4. Delete account from /settings with wrong password rejection, then valid password + DELETE
    await page.goto('/settings', { waitUntil: 'load' });
    await page.getByRole('button', { name: /delete account/i }).click();

    const dialog = page.getByRole('dialog', { name: /delete your account permanently/i });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('Current password').fill('WrongPassword999!');
    await dialog.getByLabel(/type delete to confirm/i).fill('DELETE');
    await dialog.getByRole('button', { name: /permanently delete account/i }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();

    await dialog.getByLabel('Current password').fill(password);
    await dialog.getByRole('button', { name: /permanently delete account/i }).click();

    await expect(page).toHaveURL(/\/auth\/sign-in\?deleted=1/, { timeout: 15_000 });
    await expect(page.getByText(/permanently deleted/i)).toBeVisible();

    // Session is revoked and profile returns 404
    const meAfterDelete = await page.request.get('/api/me');
    expect(meAfterDelete.status()).toBe(401);
    const deletedProfileRes = await page.request.get(`/api/users/${renamedUsername}`);
    expect(deletedProfileRes.status()).toBe(404);

    // Exclude Chromium's automatic console message for the intentional wrong-password 403 probe above
    const unexpectedConsoleErrors = consoleErrors.filter(
      (msg) => !msg.includes('status of 403 (Forbidden)'),
    );
    expect(unexpectedConsoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
