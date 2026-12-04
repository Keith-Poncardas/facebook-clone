import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Newsfeed, Likes & In-App Shares E2E (P3-S3)', () => {
  test('renders multi-author feed with visibility rules, likes, quote-shares, and Post unavailable fallback', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const baseOctet = (parseInt(runId.slice(0, 2), 16) % 200) + 20;

    const aliceUsername = `p3s3a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p3s3b_${isMobile ? 'm' : 'd'}_${runId}`;
    const carolUsername = `p3s3c_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'FeedE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const origin = baseURL ?? 'http://127.0.0.1:3000';

    async function registerUser(
      targetPage: typeof page,
      name: string,
      username: string,
      ip: string,
    ) {
      await targetPage.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
      await targetPage.goto('/auth/sign-up', { waitUntil: 'load' });
      await targetPage.getByLabel('Display name').fill(name);
      await targetPage.getByLabel('Username').fill(username);
      await targetPage.getByLabel('Email').fill(`${username}@example.com`);
      await targetPage.getByLabel('Password').fill(password);
      await targetPage.getByRole('button', { name: /create account/i }).click();
      await expect(targetPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
    }

    // 1. Register Alice (viewer) on primary page
    await registerUser(page, 'Alice Feed', aliceUsername, `203.0.113.${baseOctet}`);

    // 2. Register Bob (friend) and Carol (followed non-friend) in separate browser contexts
    const bobContext = await browser.newContext({ baseURL });
    const carolContext = await browser.newContext({ baseURL });
    const bobPage = await bobContext.newPage();
    const carolPage = await carolContext.newPage();

    try {
      await registerUser(bobPage, 'Bob Friend', bobUsername, `203.0.113.${baseOctet + 1}`);
      await registerUser(carolPage, 'Carol Followed', carolUsername, `203.0.113.${baseOctet + 2}`);

      // Resolve Bob & Carol IDs via public profile API
      const bobProfile = (await (
        await page.request.get(`/api/users/${bobUsername}`)
      ).json()) as { profile: { id: string } };
      const carolProfile = (await (
        await page.request.get(`/api/users/${carolUsername}`)
      ).json()) as { profile: { id: string } };
      const aliceProfile = (await (
        await page.request.get(`/api/users/${aliceUsername}`)
      ).json()) as { profile: { id: string } };

      // Alice & Bob become accepted friends
      const sendReqRes = await page.request.post('/api/friends/requests', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { targetUserId: bobProfile.profile.id },
      });
      expect(sendReqRes.status()).toBe(201);

      const acceptReqRes = await bobPage.request.post(
        `/api/friends/requests/${aliceProfile.profile.id}/accept`,
        { headers: { Origin: origin } },
      );
      expect(acceptReqRes.status()).toBe(200);

      // Alice follows Carol (strictly NOT friends)
      const followRes = await page.request.post('/api/follows', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { targetUserId: carolProfile.profile.id },
      });
      expect(followRes.ok()).toBe(true);

      // Bob creates PUBLIC, FRIENDS, and ONLY_ME posts
      const bobPublicText = `Bob public update ${runId}`;
      const bobFriendsText = `Bob friends secret ${runId}`;
      const bobOnlyMeText = `Bob diary ${runId}`;

      const bobPubRes = await bobPage.request.post('/api/posts', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: bobPublicText, visibility: 'PUBLIC', mediaAssetIds: [] },
      });
      expect(bobPubRes.status()).toBe(201);
      const bobPublicPost = ((await bobPubRes.json()) as { post: { id: string } }).post;

      const bobFriendsRes = await bobPage.request.post('/api/posts', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: bobFriendsText, visibility: 'FRIENDS', mediaAssetIds: [] },
      });
      expect(bobFriendsRes.status()).toBe(201);
      const bobFriendsPost = ((await bobFriendsRes.json()) as { post: { id: string } }).post;

      await bobPage.request.post('/api/posts', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: bobOnlyMeText, visibility: 'ONLY_ME', mediaAssetIds: [] },
      });

      // Carol creates PUBLIC and FRIENDS posts
      const carolPublicText = `Carol public broadcast ${runId}`;
      const carolFriendsText = `Carol friends only ${runId}`;
      await carolPage.request.post('/api/posts', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: carolPublicText, visibility: 'PUBLIC', mediaAssetIds: [] },
      });
      await carolPage.request.post('/api/posts', {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: carolFriendsText, visibility: 'FRIENDS', mediaAssetIds: [] },
      });

      // 3. Alice visits / (Newsfeed) and verifies exact visibility composition
      await page.goto('/', { waitUntil: 'load' });
      await expect(page.locator('p', { hasText: bobPublicText })).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('p', { hasText: bobFriendsText })).toBeVisible();
      await expect(page.locator('p', { hasText: carolPublicText })).toBeVisible();
      await expect(page.locator('p', { hasText: bobOnlyMeText })).toHaveCount(0);
      await expect(page.locator('p', { hasText: carolFriendsText })).toHaveCount(0);

      // Zero horizontal overflow on mobile and desktop
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(hasOverflow).toBe(false);

      // 4. Alice likes Bob's public post and verifies persistence across reload
      const bobPublicCard = page.getByTestId(`post-card-${bobPublicPost.id}`);
      const likeResponsePromise = page.waitForResponse(
        (res) =>
          res.url().endsWith(`/api/posts/${bobPublicPost.id}/like`) &&
          res.request().method() === 'POST',
      );
      await bobPublicCard.getByRole('button', { name: 'Like post' }).click();
      await expect(bobPublicCard.getByRole('button', { name: 'Unlike post' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(bobPublicCard.getByTestId(`post-likes-count-${bobPublicPost.id}`)).toContainText(
        '1 like',
      );
      const likeResponse = await likeResponsePromise;
      expect(likeResponse.status()).toBe(200);

      await page.reload({ waitUntil: 'load' });
      const reloadedCard = page.getByTestId(`post-card-${bobPublicPost.id}`);
      await expect(reloadedCard.getByRole('button', { name: 'Unlike post' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(reloadedCard.getByTestId(`post-likes-count-${bobPublicPost.id}`)).toContainText(
        '1 like',
      );

      // 5. Attempting to share Bob's FRIENDS post via API returns 403; Share button in UI is disabled
      const bobFriendsCard = page.getByTestId(`post-card-${bobFriendsPost.id}`);
      await expect(bobFriendsCard.getByRole('button', { name: 'Share' })).toBeDisabled();
      const nonPublicShareRes = await page.request.post(`/api/posts/${bobFriendsPost.id}/share`, {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { content: 'Should fail', visibility: 'PUBLIC' },
      });
      expect(nonPublicShareRes.status()).toBe(403);

      // 6. Alice quote-shares Bob's PUBLIC post via SharePostDialog
      const quoteText = `Check out Bob's post ${runId}`;
      await reloadedCard.getByRole('button', { name: 'Share' }).click();
      await expect(page.getByRole('heading', { name: 'Share post' })).toBeVisible();
      await page.getByLabel('Add commentary (optional)').fill(quoteText);
      await page.getByRole('button', { name: /share post/i }).click();

      await expect(page.locator('p', { hasText: quoteText })).toBeVisible({ timeout: 10_000 });
      await expect(reloadedCard.getByTestId(`post-shares-count-${bobPublicPost.id}`)).toContainText(
        '1 share',
      );
      await expect(page.getByTestId(`shared-post-embed-${bobPublicPost.id}`)).toBeVisible();

      // 7. Bob downgrades his PUBLIC post to FRIENDS -> Alice's reshare renders "Post unavailable"
      const downgradeRes = await bobPage.request.patch(`/api/posts/${bobPublicPost.id}`, {
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        data: { visibility: 'FRIENDS' },
      });
      expect(downgradeRes.status()).toBe(200);

      await page.reload({ waitUntil: 'load' });
      await expect(page.locator('p', { hasText: quoteText })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('shared-post-unavailable')).toBeVisible();
      await expect(page.getByTestId(`shared-post-embed-${bobPublicPost.id}`)).toHaveCount(0);

      // 8. Bob deletes the original post -> reshare continues to render "Post unavailable"
      const deleteRes = await bobPage.request.delete(`/api/posts/${bobPublicPost.id}`, {
        headers: { Origin: origin },
      });
      expect(deleteRes.status()).toBe(200);

      await page.reload({ waitUntil: 'load' });
      await expect(page.locator('p', { hasText: quoteText })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('shared-post-unavailable')).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await bobContext.close();
      await carolContext.close();
    }
  });
});
