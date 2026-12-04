import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Separate Friends & Following Systems E2E', () => {
  test('manages mutual friendships and independent follows across /u/[username] and /friends on desktop & mobile', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octetA = (parseInt(runId.slice(0, 2), 16) % 240) + 10;
    const octetB = ((octetA + 17) % 240) + 10;

    const aliceUsername = `p3s1a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p3s1b_${isMobile ? 'm' : 'd'}_${runId}`;
    const aliceEmail = `${aliceUsername}@example.com`;
    const bobEmail = `${bobUsername}@example.com`;
    const password = 'SocialE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Unauthenticated /friends redirects cleanly to /auth/sign-in
    const anonContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
    });
    const anonPage = await anonContext.newPage();
    try {
      await anonPage.goto('/friends', { waitUntil: 'load' });
      await expect(anonPage).toHaveURL(/\/auth\/sign-in/);
    } finally {
      await anonContext.close();
    }

    // 2. Register Alice in primary context
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octetA}` });
    await page.goto('/auth/sign-up', { waitUntil: 'load' });
    await page.getByLabel('Display name').fill('Alice Social');
    await page.getByLabel('Username').fill(aliceUsername);
    await page.getByLabel('Email').fill(aliceEmail);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /create account/i }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

    // 3. Register Bob in a separate authenticated context
    const bobContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
      extraHTTPHeaders: { 'x-forwarded-for': `203.0.113.${octetB}` },
    });
    const bobPage = await bobContext.newPage();

    try {
      await bobPage.goto('/auth/sign-up', { waitUntil: 'load' });
      await bobPage.getByLabel('Display name').fill('Bob Social');
      await bobPage.getByLabel('Username').fill(bobUsername);
      await bobPage.getByLabel('Email').fill(bobEmail);
      await bobPage.getByLabel('Password').fill(password);
      await bobPage.getByRole('button', { name: /create account/i }).click();
      await expect(bobPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

      // 4. Alice visits Bob's profile -> sends friend request -> verifies Follow stays independent
      await page.goto(`/u/${bobUsername}`, { waitUntil: 'load' });
      await expect(page.getByRole('heading', { level: 1, name: 'Bob Social' })).toBeVisible();
      await expect(page.getByTestId(`add-friend-${bobUsername}`)).toBeVisible();
      await expect(page.getByTestId(`follow-toggle-${bobUsername}`)).toHaveText(/Follow$/);

      const hasProfileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasProfileOverflow).toBe(false);

      await page.getByTestId(`add-friend-${bobUsername}`).click();
      await expect(page.getByTestId(`cancel-request-${bobUsername}`)).toBeVisible({
        timeout: 10_000,
      });
      // Follow must still be false (zero cross-coupling)
      await expect(page.getByTestId(`follow-toggle-${bobUsername}`)).toHaveText(/Follow$/);

      // 5. Bob opens /friends?tab=incoming -> verifies noindex, zero overflow, accepts Alice's request
      await bobPage.goto('/friends?tab=incoming', { waitUntil: 'load' });
      const robotsMeta = await bobPage
        .locator('meta[name="robots"]')
        .first()
        .getAttribute('content');
      expect(robotsMeta).toContain('noindex');

      const hasFriendsOverflow = await bobPage.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasFriendsOverflow).toBe(false);

      await expect(bobPage.getByText('Alice Social')).toBeVisible({ timeout: 10_000 });
      await bobPage.getByTestId(`accept-request-${aliceUsername}`).click();
      await expect(bobPage.getByText('No incoming friend requests')).toBeVisible({
        timeout: 10_000,
      });

      // Switch Bob to Friends tab -> Alice appears as Friend while Follow stays unpressed
      await bobPage.getByTestId('friends-tab-friends').click();
      await expect(bobPage.getByText('Alice Social')).toBeVisible({ timeout: 10_000 });
      await expect(bobPage.getByTestId(`follow-toggle-${aliceUsername}`)).toHaveText(/Follow$/);

      // 6. Alice reloads Bob's profile -> Friends = 1, Followers = 0; Alice independently follows Bob
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId(`friends-menu-${bobUsername}`)).toBeVisible();
      await expect(page.getByTestId('profile-count-friends')).toContainText('1');
      await expect(page.getByTestId('profile-count-followers')).toContainText('0');

      await page.getByTestId(`follow-toggle-${bobUsername}`).click();
      await expect(page.getByTestId(`follow-toggle-${bobUsername}`)).toHaveText(/Following/, {
        timeout: 10_000,
      });
      await expect(page.getByTestId('profile-count-followers')).toContainText('1');

      // 7. Alice unfriends Bob via confirmation dialog -> Follow MUST remain active!
      await page.getByTestId(`friends-menu-${bobUsername}`).click();
      await page.getByTestId(`unfriend-trigger-${bobUsername}`).click();
      await page.getByTestId(`confirm-unfriend-${bobUsername}`).click();

      await expect(page.getByTestId(`add-friend-${bobUsername}`)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId(`follow-toggle-${bobUsername}`)).toHaveText(/Following/);
      await expect(page.getByTestId('profile-count-friends')).toContainText('0');
      await expect(page.getByTestId('profile-count-followers')).toContainText('1');

      // 8. Public profile Followers dialog shows Alice without leaking private emails
      await page.getByTestId('profile-count-followers').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog').getByText('Alice Social')).toBeVisible({
        timeout: 10_000,
      });

      const followersApiRes = await bobContext.request.get(`/api/users/${bobUsername}/followers`);
      expect(followersApiRes.status()).toBe(200);
      const followersJsonText = await followersApiRes.text();
      expect(followersJsonText).toContain(aliceUsername);
      expect(followersJsonText).not.toContain(aliceEmail);
      expect(followersJsonText).not.toContain(bobEmail);
    } finally {
      await bobContext.close();
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
