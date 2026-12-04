import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Real-Time Direct & Group Messaging E2E (P5-S2)', () => {
  test('delivers real-time 1-on-1 messages without refresh, enforces text-only & non-member 403, and immediately evicts kicked group members across desktop and mobile viewports', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const baseOctet = (parseInt(runId.slice(0, 2), 16) % 180) + 20;
    const origin = baseURL ?? 'http://127.0.0.1:3100';

    const aliceUsername = `p5s2a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `p5s2b_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'MessagingE2ePassword123!';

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
    await registerUser(page, `Alice Chat ${runId}`, aliceUsername, `198.51.100.${baseOctet}`);

    const bobContext = await browser.newContext({
      baseURL,
      viewport: isMobile ? { width: 393, height: 851 } : { width: 1280, height: 800 },
    });
    const bobPage = await bobContext.newPage();

    try {
      await registerUser(bobPage, `Bob Chat ${runId}`, bobUsername, `198.51.100.${baseOctet + 1}`);

      // Fetch Bob's userId via /api/me
      const bobMeRes = await bobPage.request.get('/api/me');
      expect(bobMeRes.status()).toBe(200);
      const { user: bobUser } = (await bobMeRes.json()) as { user: { id: string } };

      // 2. Alice visits Bob's public profile and clicks the "Message" button to start a 1-on-1 DM
      await page.goto(`/u/${bobUsername}`, { waitUntil: 'load' });
      await page.getByTestId('profile-message-button').click();
      await expect(page).toHaveURL(/\/messages\?c=/, { timeout: 15_000 });

      const dmUrl = new URL(page.url());
      const dmId = dmUrl.searchParams.get('c');
      expect(dmId).toBeTruthy();

      // Verify zero horizontal overflow on mobile and zero file inputs (strict text-only UI)
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(hasOverflow).toBe(false);

      // 3. Bob opens the exact same DM on /messages?c=<dmId>
      await bobPage.goto(`/messages?c=${dmId}`, { waitUntil: 'load' });
      await expect(bobPage.getByTestId('chat-thread-pane')).toBeVisible({ timeout: 15_000 });

      // Give both Socket.IO clients a brief moment to complete handshake + room join
      await page.waitForTimeout(800);

      // 4. Alice types -> Bob sees live typing indicator, then Alice sends -> Bob receives without page refresh
      const dmMessage = `Live DM hello ${runId}`;
      await page.getByTestId('message-input').fill(dmMessage);
      await expect(bobPage.getByTestId('typing-indicator')).toContainText(`Alice Chat ${runId}`, {
        timeout: 10_000,
      });

      await page.getByTestId('send-message-button').click();
      await expect(page.getByTestId('message-list').getByText(dmMessage)).toBeVisible({
        timeout: 10_000,
      });
      await expect(bobPage.getByTestId('message-list').getByText(dmMessage)).toBeVisible({
        timeout: 10_000,
      });

      // Bob's open chat marks it read automatically -> Alice sees Bob's Messenger seen avatar in real time
      await expect(page.getByTestId(`seen-avatar-${bobUsername}`)).toBeVisible({
        timeout: 10_000,
      });

      // 5. Verify strict text-only enforcement on the API (reject extra attachment keys with 400)
      const attachmentRejectRes = await page.request.post(`/api/conversations/${dmId}/messages`, {
        headers: { origin },
        data: { body: 'With image', attachments: ['https://example.com/a.jpg'] },
      });
      expect(attachmentRejectRes.status()).toBe(400);

      // 6. Alice creates a Group Chat with Bob via API, both open it, Alice renames it & kicks Bob
      const createGroupRes = await page.request.post('/api/conversations/group', {
        headers: { origin },
        data: { name: `Project Room ${runId}`, memberIds: [bobUser.id] },
      });
      expect(createGroupRes.status()).toBe(201);
      const { conversation: groupConv } = (await createGroupRes.json()) as {
        conversation: { id: string };
      };

      await Promise.all([
        page.goto(`/messages?c=${groupConv.id}`, { waitUntil: 'load' }),
        bobPage.goto(`/messages?c=${groupConv.id}`, { waitUntil: 'load' }),
      ]);
      await expect(page.getByTestId('active-chat-title')).toHaveText(`Project Room ${runId}`, {
        timeout: 15_000,
      });
      await expect(bobPage.getByTestId('active-chat-title')).toHaveText(`Project Room ${runId}`, {
        timeout: 15_000,
      });

      await page.waitForTimeout(800);

      // Alice sends a live group message -> Bob sees it without refresh
      const groupMsg = `Welcome to the group ${runId}`;
      await page.getByTestId('message-input').fill(groupMsg);
      await page.getByTestId('send-message-button').click();
      await expect(bobPage.getByTestId('message-list').getByText(groupMsg)).toBeVisible({
        timeout: 10_000,
      });

      // Alice opens Group Info, renames the group, and kicks Bob
      await page.getByTestId('open-group-info').click();
      await expect(page.getByTestId('group-info-dialog')).toBeVisible();

      await page.getByTestId('rename-group-input').fill(`Renamed Room ${runId}`);
      await page.getByTestId('rename-group-submit').click();
      await expect(page.getByText('Group name updated.')).toBeVisible({ timeout: 10_000 });

      await page.getByTestId(`group-remove-member-${bobUsername}`).click();
      await expect(page.getByText('Member removed from group.')).toBeVisible({ timeout: 10_000 });

      // Bob is immediately evicted in his open browser without page reload!
      await expect(bobPage.getByTestId('eviction-banner')).toContainText(
        'You were removed from this group.',
        { timeout: 10_000 },
      );
      await expect(bobPage.getByTestId('message-input')).toBeDisabled();

      // And subsequent messages from Alice do NOT reach Bob's evicted browser; Bob's API attempts get 403
      await page.keyboard.press('Escape');
      const postKickMsg = `Secret post-kick message ${runId}`;
      await page.getByTestId('message-input').fill(postKickMsg);
      await page.getByTestId('send-message-button').click();
      await expect(page.getByTestId('message-list').getByText(postKickMsg)).toBeVisible({
        timeout: 10_000,
      });

      await bobPage.waitForTimeout(500);
      await expect(bobPage.getByTestId('message-list').getByText(postKickMsg)).toHaveCount(0);

      const kickedApiRes = await bobPage.request.post(
        `/api/conversations/${groupConv.id}/messages`,
        {
          headers: { origin },
          data: { body: 'Bypass attempt' },
        },
      );
      expect(kickedApiRes.status()).toBe(403);
    } finally {
      await bobContext.close();
    }
  });
});
