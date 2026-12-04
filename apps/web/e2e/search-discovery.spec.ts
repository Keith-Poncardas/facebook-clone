import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Search & Discover People E2E (P3-S4)', () => {
  test('enforces auth guards on /search and search/discover APIs for unauthenticated visitors', async ({
    page,
  }) => {
    const searchApiRes = await page.request.get('/api/search?q=alice');
    expect(searchApiRes.status()).toBe(401);

    const discoverApiRes = await page.request.get('/api/discover/people');
    expect(discoverApiRes.status()).toBe(401);

    await page.goto('/search', { waitUntil: 'load' });
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });

  test('supports user search, strict PUBLIC-only post search, header search input, and Discover People inline actions across viewports', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const baseOctet = (parseInt(runId.slice(0, 2), 16) % 200) + 15;
    const origin = baseURL ?? 'http://127.0.0.1:3000';

    const aliceUsername = `p3s4a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p3s4b_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobEmail = `${bobUsername}@private-e2e.example.com`;
    const password = 'SearchE2ePassword123!';
    const keyword = `srchkw_${isMobile ? 'm' : 'd'}_${runId}`;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    async function registerUser(
      targetPage: typeof page,
      name: string,
      username: string,
      email: string,
      ip: string,
    ) {
      await targetPage.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
      await targetPage.goto('/auth/sign-up', { waitUntil: 'load' });
      await targetPage.getByLabel('Display name').fill(name);
      await targetPage.getByLabel('Username').fill(username);
      await targetPage.getByLabel('Email').fill(email);
      await targetPage.getByLabel('Password').fill(password);
      await targetPage.getByRole('button', { name: /create account/i }).click();
      await expect(targetPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
    }

    // 1. Register Alice (viewer) and Bob (target) in isolated sessions
    await registerUser(
      page,
      `Alice Searcher ${runId}`,
      aliceUsername,
      `${aliceUsername}@private-e2e.example.com`,
      `198.51.100.${baseOctet}`,
    );

    const bobContext = await browser.newContext({ baseURL });
    const bobPage = await bobContext.newPage();

    try {
      await registerUser(
        bobPage,
        `Bob Discoverable ${runId}`,
        bobUsername,
        bobEmail,
        `198.51.100.${baseOctet + 1}`,
      );

      // 2. Bob publishes PUBLIC, FRIENDS, and ONLY_ME posts containing the same keyword
      const publicContent = `Bob PUBLIC post ${keyword}`;
      const friendsContent = `Bob FRIENDS secret ${keyword}`;
      const onlyMeContent = `Bob ONLY_ME secret ${keyword}`;

      for (const [content, visibility] of [
        [publicContent, 'PUBLIC'],
        [friendsContent, 'FRIENDS'],
        [onlyMeContent, 'ONLY_ME'],
      ] as const) {
        const res = await bobPage.request.post('/api/posts', {
          headers: { origin },
          data: { content, visibility },
        });
        expect(res.status()).toBe(201);
      }

      // 3. Verify Discover People entry & inline Follow action (sidebar on desktop, /search on mobile)
      if (!isMobile) {
        await page.goto('/', { waitUntil: 'load' });
        const widget = page.getByTestId('discover-people-widget');
        await expect(widget).toBeVisible();
        await expect(widget.getByTestId(`discover-widget-item-${bobUsername}`)).toBeVisible();

        // Click Follow inline in sidebar widget
        const followPromise = page.waitForResponse(
          (res) => res.url().includes('/api/follows') && res.request().method() === 'POST',
        );
        await widget.getByTestId(`discover-widget-follow-toggle-${bobUsername}`).click();
        expect((await followPromise).status()).toBe(201);
        await expect(
          widget.getByTestId(`discover-widget-follow-toggle-${bobUsername}`),
        ).toHaveAttribute('aria-pressed', 'true');

        // Submit desktop header search input for Bob
        const headerInput = page.getByTestId('desktop-header-search-input');
        await headerInput.fill(bobUsername);
        await headerInput.press('Enter');
        await expect(page).toHaveURL(new RegExp(`/search\\?q=${bobUsername}`));
      } else {
        // Mobile: tap topbar search button -> /search -> Discover People section
        await page
          .getByTestId('mobile-topbar')
          .getByRole('link', { name: /search socialbook/i })
          .click();
        await expect(page).toHaveURL(/\/search/);

        const discoverSection = page.getByTestId('discover-people-section');
        await expect(discoverSection).toBeVisible();
        await expect(discoverSection.getByText(`@${bobUsername}`)).toBeVisible();

        const followPromise = page.waitForResponse(
          (res) => res.url().includes('/api/follows') && res.request().method() === 'POST',
        );
        await discoverSection.getByTestId(`follow-toggle-${bobUsername}`).click();
        expect((await followPromise).status()).toBe(201);
        await expect(discoverSection.getByTestId(`follow-toggle-${bobUsername}`)).toHaveAttribute(
          'aria-pressed',
          'true',
        );

        await page.getByTestId('search-page-input').fill(bobUsername);
        await page.getByTestId('search-page-submit').click();
        await expect(page).toHaveURL(new RegExp(`/search\\?q=${bobUsername}`));
      }

      // 4. Verify User Search results, zero private email leakage, and inline Add Friend
      const usersResults = page.getByTestId('search-users-results');
      await expect(usersResults).toBeVisible();
      await expect(usersResults.getByText(`Bob Discoverable ${runId}`)).toBeVisible();
      await expect(usersResults.getByText(`@${bobUsername}`)).toBeVisible();

      const pageHtml = await page.content();
      expect(pageHtml).not.toContain(bobEmail);

      // Verify independent Follow persisted & send friend request inline
      await expect(usersResults.getByTestId(`follow-toggle-${bobUsername}`)).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      const friendReqPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/friends/requests') && res.request().method() === 'POST',
      );
      await usersResults.getByTestId(`add-friend-${bobUsername}`).click();
      expect((await friendReqPromise).status()).toBe(201);
      await expect(usersResults.getByTestId(`cancel-request-${bobUsername}`)).toBeVisible();

      // 5. After sending friend request, Bob is excluded from Discover People
      await page.goto('/search', { waitUntil: 'load' });
      const discoverAfterRequest = page.getByTestId('discover-people-section');
      await expect(discoverAfterRequest).toBeVisible();
      await expect(discoverAfterRequest.getByText(`@${bobUsername}`)).toHaveCount(0);

      // 6. Bob accepts Alice's friend request so Alice is an accepted friend
      const aliceProfile = (await (
        await page.request.get(`/api/users/${aliceUsername}`)
      ).json()) as { profile: { id: string } };
      const acceptRes = await bobPage.request.post(
        `/api/friends/requests/${aliceProfile.profile.id}/accept`,
        { headers: { origin } },
      );
      expect(acceptRes.status()).toBe(200);

      // 7. Search Public Posts for keyword: PUBLIC appears, FRIENDS & ONLY_ME NEVER leak
      await page.getByTestId('search-page-input').fill(keyword);
      await page.getByTestId('search-page-submit').click();
      await page.getByTestId('search-tab-posts').click();

      const postsResults = page.getByTestId('search-posts-results');
      await expect(postsResults).toBeVisible();
      await expect(postsResults.getByText(publicContent)).toBeVisible();
      await expect(postsResults.getByText(friendsContent)).toHaveCount(0);
      await expect(postsResults.getByText(onlyMeContent)).toHaveCount(0);

      // 8. Verify zero horizontal overflow & zero console/page errors
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await bobContext.close();
    }
  });
});
