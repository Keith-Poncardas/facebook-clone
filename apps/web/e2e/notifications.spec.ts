import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Real-Time In-App Notifications E2E (P5-S3)', () => {
  test('delivers live notifications and badge increments without refresh, supports mark-one and mark-all read, and deep-links cleanly on desktop and mobile', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const baseOctet = (parseInt(runId.slice(0, 2), 16) % 180) + 20;
    const origin = baseURL ?? 'http://127.0.0.1:3100';

    const aliceUsername = `p5s3a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p5s3b_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'NotifE2ePassword123!';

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
      await targetPage.getByLabel('Email').fill(`${username}@private-e2e.example.com`);
      await targetPage.getByLabel('Password').fill(password);
      await targetPage.getByRole('button', { name: /create account/i }).click();
      await expect(targetPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
    }

    // 1. Register Alice and Bob in two independent browser contexts
    await registerUser(page, `Alice Bell ${runId}`, aliceUsername, `198.51.100.${baseOctet}`);

    const bobContext = await browser.newContext({
      baseURL,
      viewport: isMobile ? { width: 393, height: 851 } : { width: 1280, height: 800 },
    });
    const bobPage = await bobContext.newPage();

    try {
      await registerUser(bobPage, `Bob Bell ${runId}`, bobUsername, `198.51.100.${baseOctet + 1}`);

      // Fetch Alice's userId and create a PUBLIC post as Alice
      const aliceMeRes = await page.request.get('/api/me');
      expect(aliceMeRes.status()).toBe(200);
      const { user: aliceUser } = (await aliceMeRes.json()) as { user: { id: string } };

      const createPostRes = await page.request.post('/api/posts', {
        headers: { origin },
        data: {
          content: `Live notification test post ${runId}`,
          visibility: 'PUBLIC',
        },
      });
      expect(createPostRes.status()).toBe(201);
      const { post: alicePost } = (await createPostRes.json()) as { post: { id: string } };

      // Give Alice's Socket.IO client a moment to join user:<aliceId>
      await page.waitForTimeout(800);

      // 2. While Alice stays on /feed, Bob likes Alice's post -> Alice sees unread notification badge appear live without refresh!
      const likeRes = await bobPage.request.post(`/api/posts/${alicePost.id}/like`, {
        headers: { origin },
      });
      expect(likeRes.status()).toBe(200);

      const badgeTestId = isMobile ? 'mobile-badge-notifications' : 'desktop-badge-notifications';
      await expect(page.getByTestId(badgeTestId)).toHaveText('1', { timeout: 10_000 });

      // 3. Alice navigates to /notifications and checks no horizontal overflow + live notification item
      await page.goto('/notifications', { waitUntil: 'load' });
      await expect(page.getByTestId('notifications-list')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('notifications-list')).toContainText(`Bob Bell ${runId}`);
      await expect(page.getByTestId('notifications-list')).toContainText('liked your post');

      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(hasOverflow).toBe(false);

      // Give Socket.IO a moment to reconnect after navigation to /notifications
      await page.waitForTimeout(800);

      // 4. Bob comments on Alice's post and follows Alice while Alice stays on /notifications -> live prepending without refresh!
      const commentRes = await bobPage.request.post(`/api/posts/${alicePost.id}/comments`, {
        headers: { origin },
        data: { content: `Live comment notification ${runId}` },
      });
      expect(commentRes.status()).toBe(201);
      const { comment: bobComment } = (await commentRes.json()) as { comment: { id: string } };

      await expect(page.getByTestId('notifications-list')).toContainText('commented on your post', {
        timeout: 10_000,
      });
      await expect(page.getByTestId(badgeTestId)).toHaveText('2', { timeout: 10_000 });

      const followRes = await bobPage.request.post('/api/follows', {
        headers: { origin },
        data: { targetUserId: aliceUser.id },
      });
      expect(followRes.status()).toBe(201);

      await expect(page.getByTestId('notifications-list')).toContainText('started following you', {
        timeout: 10_000,
      });
      await expect(page.getByTestId(badgeTestId)).toHaveText('3', { timeout: 10_000 });

      // 5. Mark a single notification as read -> badge decrements from 3 to 2
      const firstMarkReadBtn = page.locator('[data-testid^="mark-read-"]').first();
      await firstMarkReadBtn.click();
      await expect(page.getByTestId(badgeTestId)).toHaveText('2', { timeout: 10_000 });

      // 6. Mark all as read -> badge disappears and Unread tab shows empty state
      await page.getByTestId('mark-all-read-button').click();
      await expect(page.getByTestId(badgeTestId)).toHaveCount(0, { timeout: 10_000 });

      await page.getByTestId('notifications-tab-unread').click();
      await expect(page.getByTestId('notifications-empty-state')).toContainText('All caught up!', {
        timeout: 10_000,
      });

      // 7. Switch back to All and click the comment notification deep-link -> navigates to /posts/<id>?comment=<id>#comment-<id> and highlights the comment
      await page.getByTestId('notifications-tab-all').click();
      const commentNotifLink = page
        .getByTestId('notifications-list')
        .getByRole('link', { name: /commented on your post/i });
      await expect(commentNotifLink).toHaveAttribute(
        'href',
        `/posts/${alicePost.id}?comment=${bobComment.id}#comment-${bobComment.id}`,
      );
      await commentNotifLink.click();
      await expect(page).toHaveURL(
        new RegExp(`/posts/${alicePost.id}\\?comment=${bobComment.id}#comment-${bobComment.id}`),
        {
          timeout: 15_000,
        },
      );
      await expect(page.locator(`#comment-${bobComment.id}`)).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(`#comment-${bobComment.id}`)).toHaveAttribute(
        'data-highlighted',
        'true',
        { timeout: 5_000 },
      );
    } finally {
      await bobContext.close();
    }
  });
});
