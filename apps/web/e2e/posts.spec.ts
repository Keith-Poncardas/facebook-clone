import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Posts CRUD, Visibility & Detail Page E2E (P3-S2)', () => {
  test('creates, edits, enforces visibility across users/anon, and deletes posts on desktop & mobile', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octetA = (parseInt(runId.slice(0, 2), 16) % 230) + 15;
    const octetB = ((octetA + 23) % 230) + 15;

    const aliceUsername = `p3s2a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p3s2b_${isMobile ? 'm' : 'd'}_${runId}`;
    const aliceEmail = `${aliceUsername}@example.com`;
    const bobEmail = `${bobUsername}@example.com`;
    const password = 'PostsE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Register Alice
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octetA}` });
    await page.goto('/auth/sign-up', { waitUntil: 'load' });
    await page.getByLabel('Display name').fill('Alice Writer');
    await page.getByLabel('Username').fill(aliceUsername);
    await page.getByLabel('Email').fill(aliceEmail);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /create account/i }).click();
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

    // 2. Alice publishes a PUBLIC post from her own profile timeline
    await page.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
    const publicText = `Public hello from Alice ${runId}`;
    await page.getByTestId('post-composer-trigger').click();
    await page.getByLabel('Post content').fill(publicText);
    await page.getByLabel('Post visibility').selectOption('PUBLIC');
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByTestId('post-composer-dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('p', { hasText: publicText })).toBeVisible({ timeout: 10_000 });

    // Also create a FRIENDS post and an ONLY_ME post
    const friendsText = `Friends secret from Alice ${runId}`;
    await page.getByTestId('post-composer-trigger').click();
    await page.getByLabel('Post content').fill(friendsText);
    await page.getByLabel('Post visibility').selectOption('FRIENDS');
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByTestId('post-composer-dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('p', { hasText: friendsText })).toBeVisible({ timeout: 10_000 });

    const onlyMeText = `Private diary from Alice ${runId}`;
    await page.getByTestId('post-composer-trigger').click();
    await page.getByLabel('Post content').fill(onlyMeText);
    await page.getByLabel('Post visibility').selectOption('ONLY_ME');
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByTestId('post-composer-dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('p', { hasText: onlyMeText })).toBeVisible({ timeout: 10_000 });

    // Verify zero horizontal overflow on profile with posts
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);

    // Grab post IDs via API as Alice
    const listRes = await page.request.get(`/api/users/${aliceUsername}/posts?limit=10`);
    expect(listRes.status()).toBe(200);
    const listPayload = (await listRes.json()) as {
      items: Array<{ id: string; content: string; visibility: string }>;
    };
    const publicPost = listPayload.items.find((p) => p.visibility === 'PUBLIC')!;
    const friendsPost = listPayload.items.find((p) => p.visibility === 'FRIENDS')!;
    const onlyMePost = listPayload.items.find((p) => p.visibility === 'ONLY_ME')!;
    expect(publicPost).toBeTruthy();
    expect(friendsPost).toBeTruthy();
    expect(onlyMePost).toBeTruthy();

    // 3. Unauthenticated visitor sees PUBLIC post only on /u/[username] and /posts/[id], never leaks email
    const anonContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
    });
    const anonPage = await anonContext.newPage();
    try {
      await anonPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(anonPage.getByText(publicText)).toBeVisible();
      await expect(anonPage.getByText(friendsText)).toHaveCount(0);
      await expect(anonPage.getByText(onlyMeText)).toHaveCount(0);
      expect(await anonPage.content()).not.toContain(aliceEmail);

      await anonPage.goto(`/posts/${publicPost.id}`, { waitUntil: 'load' });
      await expect(anonPage.getByText(publicText)).toBeVisible();
      expect(await anonPage.content()).not.toContain(aliceEmail);

      // Non-public post detail returns 404 to unauthenticated visitor
      const friendsDetailRes = await anonPage.goto(`/posts/${friendsPost.id}`, {
        waitUntil: 'load',
      });
      expect(friendsDetailRes?.status()).toBe(404);
      const onlyMeApiRes = await anonPage.request.get(`/api/posts/${onlyMePost.id}`);
      expect(onlyMeApiRes.status()).toBe(404);
    } finally {
      await anonContext.close();
    }

    // 4. Register Bob (initially NOT a friend) -> verifies non-friend isolation & 403 edit/delete
    const bobContext = await browser.newContext({
      baseURL,
      viewport: page.viewportSize() ?? undefined,
      extraHTTPHeaders: { 'x-forwarded-for': `203.0.113.${octetB}` },
    });
    const bobPage = await bobContext.newPage();

    try {
      await bobPage.goto('/auth/sign-up', { waitUntil: 'load' });
      await bobPage.getByLabel('Display name').fill('Bob Reader');
      await bobPage.getByLabel('Username').fill(bobUsername);
      await bobPage.getByLabel('Email').fill(bobEmail);
      await bobPage.getByLabel('Password').fill(password);
      await bobPage.getByRole('button', { name: /create account/i }).click();
      await expect(bobPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

      // Before becoming friends: Bob sees PUBLIC only
      await bobPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(bobPage.getByText(publicText)).toBeVisible();
      await expect(bobPage.getByText(friendsText)).toHaveCount(0);
      await expect(bobPage.getByText(onlyMeText)).toHaveCount(0);

      // Bob cannot edit or delete Alice's post (HTTP 403)
      const origin = baseURL ?? 'http://127.0.0.1:3005';
      const patchRes = await bobPage.request.patch(`/api/posts/${publicPost.id}`, {
        headers: { Origin: origin },
        data: { content: 'Bob tamper attempt' },
      });
      expect(patchRes.status()).toBe(403);

      const deleteRes = await bobPage.request.delete(`/api/posts/${publicPost.id}`, {
        headers: { Origin: origin },
      });
      expect(deleteRes.status()).toBe(403);

      // Bob sends friend request & Alice accepts
      await bobPage.getByTestId(`add-friend-${aliceUsername}`).click();
      await expect(bobPage.getByTestId(`cancel-request-${aliceUsername}`)).toBeVisible({
        timeout: 10_000,
      });

      await page.goto('/friends?tab=incoming', { waitUntil: 'load' });
      await page.getByTestId(`accept-request-${bobUsername}`).click();
      await expect(page.getByText('No incoming friend requests')).toBeVisible({
        timeout: 10_000,
      });

      // Now as accepted friend: Bob sees PUBLIC + FRIENDS (still never ONLY_ME)
      await bobPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(bobPage.getByText(publicText)).toBeVisible();
      await expect(bobPage.getByText(friendsText)).toBeVisible();
      await expect(bobPage.getByText(onlyMeText)).toHaveCount(0);

      // Bob opens FRIENDS post detail and verifies robots noindex, nofollow meta tag
      await bobPage.goto(`/posts/${friendsPost.id}`, { waitUntil: 'load' });
      await expect(bobPage.getByText(friendsText)).toBeVisible();
      const robotsContent = await bobPage
        .locator('meta[name="robots"]')
        .getAttribute('content');
      expect(robotsContent).toContain('noindex');
      expect(robotsContent).toContain('nofollow');
    } finally {
      await bobContext.close();
    }

    // 5. Alice edits her PUBLIC post on /posts/[id] and then deletes it
    await page.goto(`/posts/${publicPost.id}`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Post options' }).click();
    await page.getByRole('menuitem', { name: /edit post/i }).click();

    const editedText = `Public edited by Alice ${runId}`;
    await page.getByLabel('Post text').fill(editedText);
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(page.getByText(editedText)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/edited/i)).toBeVisible();

    await page.getByRole('button', { name: 'Post options' }).click();
    await page.getByRole('menuitem', { name: /delete post/i }).click();
    await page.getByRole('button', { name: /^delete post$/i }).click();
    await expect(page).toHaveURL(new RegExp(`/u/${aliceUsername}`), { timeout: 10_000 });
    await expect(page.getByText(editedText)).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
