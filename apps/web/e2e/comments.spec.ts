import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Nested Comments, Likes, Soft-Delete & Subtree Reply-Locking E2E (P4-S1)', () => {
  test('supports 3-level nesting, L3 attachment, likes, editing, UI + API subtree reply-locking, soft-delete, and post-author deletion across viewports', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const baseOctet = (parseInt(runId.slice(0, 2), 16) % 190) + 20;
    const origin = baseURL ?? 'http://127.0.0.1:3000';

    const aliceUsername = `p4s1a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p4s1b_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'CommentsE2ePassword123!';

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

    // 1. Register Alice (post author) and Bob (commenter) in isolated sessions
    await registerUser(page, `Alice Author ${runId}`, aliceUsername, `198.51.100.${baseOctet}`);

    const bobContext = await browser.newContext({ baseURL });
    const bobPage = await bobContext.newPage();

    try {
      await registerUser(bobPage, `Bob Commenter ${runId}`, bobUsername, `198.51.100.${baseOctet + 1}`);

      // 2. Alice publishes a PUBLIC post and a FRIENDS post
      const publicPostRes = await page.request.post('/api/posts', {
        headers: { origin },
        data: { content: `Public discussion ${runId}`, visibility: 'PUBLIC' },
      });
      expect(publicPostRes.status()).toBe(201);
      const { post: publicPost } = (await publicPostRes.json()) as { post: { id: string } };

      const friendsPostRes = await page.request.post('/api/posts', {
        headers: { origin },
        data: { content: `Friends only discussion ${runId}`, visibility: 'FRIENDS' },
      });
      expect(friendsPostRes.status()).toBe(201);
      const { post: friendsPost } = (await friendsPostRes.json()) as { post: { id: string } };

      // 3. Unauthenticated visitor can read PUBLIC comments (read-only) and gets 401 on write / 404 on FRIENDS
      const anonContext = await browser.newContext({ baseURL });
      const anonPage = await anonContext.newPage();
      try {
        const anonReadPublic = await anonPage.request.get(`/api/posts/${publicPost.id}/comments`);
        expect(anonReadPublic.status()).toBe(200);

        const anonWrite = await anonPage.request.post(`/api/posts/${publicPost.id}/comments`, {
          headers: { origin },
          data: { content: 'Anonymous attempt' },
        });
        expect(anonWrite.status()).toBe(401);

        const anonReadFriends = await anonPage.request.get(`/api/posts/${friendsPost.id}/comments`);
        expect(anonReadFriends.status()).toBe(404);

        await anonPage.goto(`/posts/${publicPost.id}`, { waitUntil: 'load' });
        await expect(anonPage.getByText(/sign in to comment/i)).toBeVisible();
      } finally {
        await anonContext.close();
      }

      // 4. Alice navigates to /posts/[id] and creates a Level-1 comment
      await page.goto(`/posts/${publicPost.id}`, { waitUntil: 'load' });
      await page.getByTestId('comment-composer-input').fill(`Alice L1 root ${runId}`);
      await page.getByTestId('comment-composer-submit').click();
      await expect(page.getByText(`Alice L1 root ${runId}`)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('comments-section-count')).toHaveText('1');

      // Retrieve L1 comment ID from the rendered item
      const l1Item = page.locator('[data-depth="1"]').first();
      const l1TestId = await l1Item.getAttribute('data-testid');
      const l1Id = l1TestId!.replace('comment-item-', '');

      // 5. Bob opens the post, likes Alice's L1 comment, and posts a Level-2 reply
      await bobPage.goto(`/posts/${publicPost.id}`, { waitUntil: 'load' });
      await bobPage.getByTestId(`comment-like-${l1Id}`).click();
      await expect(bobPage.getByTestId(`comment-like-${l1Id}`)).toHaveAttribute('aria-pressed', 'true');
      await expect(bobPage.getByTestId(`comment-likes-count-${l1Id}`)).toContainText('1 like');

      await bobPage.getByTestId(`comment-reply-trigger-${l1Id}`).click();
      await bobPage.getByTestId(`reply-input-${l1Id}`).fill(`Bob L2 reply ${runId}`);
      await bobPage.getByTestId(`reply-submit-${l1Id}`).click();
      await expect(bobPage.getByText(`Bob L2 reply ${runId}`)).toBeVisible({ timeout: 10_000 });

      const l2Item = bobPage.locator('[data-depth="2"]').first();
      const l2Id = (await l2Item.getAttribute('data-testid'))!.replace('comment-item-', '');

      // 6. Alice reloads, edits her L1 comment, and replies to Bob's L2 comment (creating Level 3)
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId(`comment-likes-count-${l1Id}`)).toContainText('1 like');

      await page.getByTestId(`comment-options-${l1Id}`).click();
      await page.getByRole('menuitem', { name: /edit comment/i }).click();
      await page.getByTestId(`edit-comment-input-${l1Id}`).fill(`Alice L1 edited ${runId}`);
      await page.getByTestId(`save-edit-comment-${l1Id}`).click();
      await expect(page.getByText(`Alice L1 edited ${runId}`)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId(`comment-item-${l1Id}`)).toContainText('Edited');

      await page.getByTestId(`comment-reply-trigger-${l2Id}`).click();
      await page.getByTestId(`reply-input-${l2Id}`).fill(`Alice L3 reply ${runId}`);
      await page.getByTestId(`reply-submit-${l2Id}`).click();
      await expect(page.getByText(`Alice L3 reply ${runId}`)).toBeVisible({ timeout: 10_000 });

      const l3Item = page.locator('[data-depth="3"]').first();
      const l3Id = (await l3Item.getAttribute('data-testid'))!.replace('comment-item-', '');

      // 7. Bob reloads and replies to Alice's Level-3 comment -> attaches at Level 3 under Bob's L2
      await bobPage.reload({ waitUntil: 'load' });
      await bobPage.getByTestId(`comment-reply-trigger-${l3Id}`).click();
      await bobPage.getByTestId(`reply-input-${l3Id}`).fill(`Bob reply-to-L3 ${runId}`);
      await bobPage.getByTestId(`reply-submit-${l3Id}`).click();
      await expect(bobPage.getByText(`Bob reply-to-L3 ${runId}`)).toBeVisible({ timeout: 10_000 });
      await expect(bobPage.locator('[data-depth="3"]')).toHaveCount(2);

      // 8. Alice reloads to see Bob's reply, then disables replies on her Level-1 comment -> UI + Backend 403 subtree enforcement
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByText(`Bob reply-to-L3 ${runId}`)).toBeVisible();
      await page.getByTestId(`comment-options-${l1Id}`).click();
      await page.getByRole('menuitem', { name: /disable replies/i }).click();
      await expect(page.getByTestId(`comment-replies-disabled-badge-${l1Id}`)).toContainText(
        'Replies disabled for others',
      );
      // Locking author Alice STILL sees Reply trigger on her own locked comment
      await expect(page.getByTestId(`comment-reply-trigger-${l1Id}`)).toBeVisible();

      // Bob reloads -> Reply triggers hidden across L1, L2, and L3 with lock badges
      await bobPage.reload({ waitUntil: 'load' });
      await expect(bobPage.getByTestId(`comment-replies-disabled-badge-${l1Id}`)).toContainText(
        'Replies disabled',
      );
      await expect(bobPage.getByTestId(`comment-reply-trigger-${l1Id}`)).toHaveCount(0);
      await expect(bobPage.getByTestId(`comment-reply-trigger-${l2Id}`)).toHaveCount(0);
      await expect(bobPage.getByTestId(`comment-reply-trigger-${l3Id}`)).toHaveCount(0);

      // Direct API bypass attempts by Bob against L1, L2, and L3 ALL return HTTP 403
      for (const targetId of [l1Id, l2Id, l3Id]) {
        const bypassRes = await bobPage.request.post(`/api/posts/${publicPost.id}/comments`, {
          headers: { origin },
          data: { content: 'Direct API bypass attempt', parentCommentId: targetId },
        });
        expect(bypassRes.status()).toBe(403);
      }

      // 9. Alice deletes her L1 parent comment (has child replies) -> soft-deleted placeholder "[Comment deleted]"
      await page.getByTestId(`comment-options-${l1Id}`).click();
      await page.getByRole('menuitem', { name: /delete comment/i }).click();
      await page.getByTestId(`confirm-delete-comment-${l1Id}`).click();
      await expect(page.getByTestId(`comment-deleted-${l1Id}`)).toHaveText('[Comment deleted]');
      // Child replies remain visible!
      await expect(page.getByText(`Bob L2 reply ${runId}`)).toBeVisible();
      await expect(page.getByText(`Bob reply-to-L3 ${runId}`)).toBeVisible();

      // 10. Post author Alice deletes Bob's Level-3 leaf comment via post-author moderation rights
      const bobL3Leaf = page
        .locator('[data-depth="3"]')
        .filter({ hasText: `Bob reply-to-L3 ${runId}` });
      const bobL3Id = (await bobL3Leaf.getAttribute('data-testid'))!.replace('comment-item-', '');

      await page.getByTestId(`comment-options-${bobL3Id}`).click();
      await page.getByRole('menuitem', { name: /delete comment/i }).click();
      await page.getByTestId(`confirm-delete-comment-${bobL3Id}`).click();
      await expect(page.getByText(`Bob reply-to-L3 ${runId}`)).toHaveCount(0);

      // 11. Verify zero horizontal overflow on mobile & desktop and zero console/page errors
      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflowPx).toBeLessThanOrEqual(1);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await bobContext.close();
    }
  });
});
