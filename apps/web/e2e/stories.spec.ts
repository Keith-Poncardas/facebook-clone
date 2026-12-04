import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, eq, generateUuidV7, mediaAssets, stories } from '@repo/db';
import { expect, type Page, test } from '@playwright/test';
import dotenv from 'dotenv';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../../.env') });
dotenv.config({ path: path.resolve(currentDir, '../.env') });

// Minimal valid 1x1 blue PNG (67 bytes) for real magic-byte upload verification.
const ONE_BY_ONE_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const HAS_CLOUDINARY_ENV = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET,
);

function getDbHandle() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL must be set to run Stories E2E expiry verification.');
  }
  return createDb({ connectionUrl: url, driver: 'pg' });
}

async function assertNoHorizontalOverflow(page: Page) {
  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(hasOverflow).toBe(false);
}

async function registerUser(
  targetPage: Page,
  name: string,
  username: string,
  password: string,
  ip: string,
) {
  await targetPage.setExtraHTTPHeaders({ 'x-forwarded-for': ip });
  await targetPage.goto('/auth/sign-up', { waitUntil: 'load' });
  await targetPage.getByLabel('Display name').fill(name);
  await targetPage.getByLabel('Username').fill(username);
  await targetPage.getByLabel('Email').fill(`${username}@stories-e2e.example.com`);
  await targetPage.getByLabel('Password').fill(password);
  await targetPage.getByRole('button', { name: /create account/i }).click();
  await expect(targetPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });
}

test.describe('Stories (My Day), Visibility Rings, Reactions & Chat Snapshots E2E (FEAT-004)', () => {
  test.describe.configure({ timeout: 120_000 });

  test('Scenarios 1-5: creates image-only & 3-style text stories, enforces max-3 cap + concurrency, plays grouped slideshow, and handles 24h auto-expiry on desktop & mobile', async ({
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octet = (parseInt(runId.slice(0, 2), 16) % 180) + 20;
    const origin = baseURL ?? 'http://127.0.0.1:3100';
    const aliceUsername = `st1a_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'StoriesE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const customRealtimePort =
      process.env.PLAYWRIGHT_REALTIME_PORT && process.env.PLAYWRIGHT_REALTIME_PORT !== '4000';
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // When running E2E on isolated custom ports alongside a local dev server, ignore
        // baked NEXT_PUBLIC_REALTIME_URL socket handshake mismatches on port 4000.
        if (customRealtimePort && text.includes('ws://localhost:4000/socket.io/')) {
          return;
        }
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await registerUser(page, `Alice Story ${runId}`, aliceUsername, password, `198.51.100.${octet}`);

    const meRes = await page.request.get('/api/me');
    expect(meRes.status()).toBe(200);
    const { user: alice } = (await meRes.json()) as { user: { id: string } };

    // Verify /api/uploads rejects GIF for STORY_IMAGE before Cloudinary
    const gifRejectRes = await page.request.post('/api/uploads', {
      headers: { Origin: origin },
      multipart: {
        purpose: 'STORY_IMAGE',
        file: {
          name: 'anim.gif',
          mimeType: 'image/gif',
          buffer: Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary'),
        },
      },
    });
    expect([400, 415]).toContain(gifRejectRes.status());

    // Scenario 1: Create an IMAGE-ONLY story (zero caption/overlay inputs)
    const dbHandle = getDbHandle();
    try {
      if (!HAS_CLOUDINARY_ENV) {
        const assetId = generateUuidV7();
        const secureUrl = `data:image/png;base64,${ONE_BY_ONE_PNG_BUFFER.toString('base64')}`;
        await dbHandle.db.insert(mediaAssets).values({
          id: assetId,
          ownerId: alice.id,
          purpose: 'STORY_IMAGE',
          attachedPostId: null,
          attachedStoryId: null,
          displayOrder: null,
          cloudinaryPublicId: `e2e/stories/${alice.id}/${assetId}`,
          secureUrl,
          mimeType: 'image/png',
          byteSize: ONE_BY_ONE_PNG_BUFFER.byteLength,
          width: 1,
          height: 1,
        });
        await page.route('**/api/uploads', async (route) => {
          await route.fulfill({
            status: 201,
            contentType: 'application/json',
            body: JSON.stringify({
              asset: {
                id: assetId,
                purpose: 'STORY_IMAGE',
                secureUrl,
                mimeType: 'image/png',
                byteSize: ONE_BY_ONE_PNG_BUFFER.byteLength,
                width: 1,
                height: 1,
              },
            }),
          });
        });
      }

      await expect(page.getByTestId('story-tray')).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page);

      await page.getByTestId('create-story-card').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      // Image-only mode must NOT render any text/caption textarea
      await expect(page.locator('textarea')).toHaveCount(0);

      await page.getByLabel('Upload story image').setInputFiles({
        name: 'story-photo.png',
        mimeType: 'image/png',
        buffer: ONE_BY_ONE_PNG_BUFFER,
      });
      await expect(page.getByAltText('Selected story preview')).toBeVisible({ timeout: 15_000 });
      await page.getByRole('button', { name: 'Share story' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15_000 });
      await expect(page.getByTestId('own-story-card')).toBeVisible({ timeout: 10_000 });

      if (!HAS_CLOUDINARY_ENV) {
        await page.unroute('**/api/uploads');
      }

      // Scenario 2: Create TEXT stories using all 3 background style presets
      // 2a. OCEAN_BLUE
      await page.getByTestId('create-story-card').click();
      await page.getByRole('tab', { name: /text story/i }).click();
      await page.getByTestId('story-bg-OCEAN_BLUE').click();
      await expect(page.getByTestId('text-story-preview')).toHaveAttribute(
        'data-background',
        'OCEAN_BLUE',
      );
      await page.getByLabel('Story text').fill(`Ocean vibe ${runId}`);
      await page.getByRole('button', { name: 'Share story' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

      // Scenario 3 (Concurrency Cap): Alice currently has 2 active stories.
      // Fire 2 concurrent POST /api/stories requests -> strictly 1 succeeds (201) and 1 fails (409)!
      const [concRes1, concRes2] = await Promise.all([
        page.request.post('/api/stories', {
          headers: { Origin: origin },
          data: {
            type: 'TEXT',
            visibility: 'PUBLIC',
            textContent: `Sunset race A ${runId}`,
            backgroundStyle: 'SUNSET_CORAL',
          },
        }),
        page.request.post('/api/stories', {
          headers: { Origin: origin },
          data: {
            type: 'TEXT',
            visibility: 'PUBLIC',
            textContent: `Sunset race B ${runId}`,
            backgroundStyle: 'SUNSET_CORAL',
          },
        }),
      ]);
      const concStatuses = [concRes1.status(), concRes2.status()].sort((a, b) => a - b);
      expect(concStatuses).toEqual([201, 409]);

      // Reload /feed -> Alice has 3 active stories grouped into ONE own-story-card, and Creator shows cap alert
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId('own-story-card')).toHaveCount(1);
      await expect(page.getByTestId('own-story-card')).toContainText('3');

      await page.getByTestId('create-story-card').click();
      await expect(page.getByTestId('story-cap-alert')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Share story' })).toBeDisabled();
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Scenario 5: Grouped slideshow viewer plays all 3 stories sequentially with progress segments & pause/resume
      await page.getByTestId('own-story-card').click();
      await expect(page.getByTestId('story-viewer')).toBeVisible();
      await expect(page.getByTestId('story-progress-segment')).toHaveCount(3);

      // Pause playback so auto-advance doesn't race assertions
      await page.getByRole('button', { name: 'Pause story' }).click();
      await expect(page.getByRole('button', { name: 'Resume story' })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Slide 1 is IMAGE story -> Advance to Slide 2 (OCEAN_BLUE text) -> Slide 3 (SUNSET_CORAL text)
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('story-text-canvas')).toContainText(`Ocean vibe ${runId}`);
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('story-text-canvas')).toContainText(`Sunset race`);

      // Delete Slide 3 early -> frees 1 active slot so we can test preset #3 (MIDNIGHT_SLATE)
      await page.getByRole('button', { name: 'Delete story' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete story' }).click();
      await expect(page.getByTestId('story-progress-segment')).toHaveCount(2, { timeout: 10_000 });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('story-viewer')).toHaveCount(0);

      // 2c. MIDNIGHT_SLATE preset (verifies all 3 background styles work end-to-end)
      await page.getByTestId('create-story-card').click();
      await page.getByRole('tab', { name: /text story/i }).click();
      await page.getByTestId('story-bg-MIDNIGHT_SLATE').click();
      await expect(page.getByTestId('text-story-preview')).toHaveAttribute(
        'data-background',
        'MIDNIGHT_SLATE',
      );
      await page.getByLabel('Story text').fill(`Midnight calm ${runId}`);
      await page.getByRole('button', { name: 'Share story' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });

      // Scenario 4: 24-hour auto-expiry removes expired stories from active feed, API (410), and rings
      const feedBeforeExpiry = (await (await page.request.get('/api/stories/feed')).json()) as {
        ownGroup: { stories: Array<{ id: string }> } | null;
      };
      const allAliceStoryIds = (feedBeforeExpiry.ownGroup?.stories ?? []).map((s) => s.id);
      expect(allAliceStoryIds).toHaveLength(3);

      const expiredCreatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
      for (const storyId of allAliceStoryIds) {
        await dbHandle.db
          .update(stories)
          .set({ createdAt: expiredCreatedAt, expiresAt: expiredAt })
          .where(eq(stories.id, storyId));
      }

      // Direct API returns 410 Gone
      const expiredApiRes = await page.request.get(`/api/stories/${allAliceStoryIds[0]}`);
      expect(expiredApiRes.status()).toBe(410);

      // Reload /feed -> own-story-card disappears completely and slot counter resets to 0 / 3
      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId('own-story-card')).toHaveCount(0);
      await page.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(page.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'none',
      );
    } finally {
      await dbHandle.close();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Scenarios 6-16: enforces PUBLIC vs PRIVATE visibility, visibility-aware Story Rings across all surfaces, heart reactions, deduplicated notifications, Messenger DM replies + clickable snapshots, and expired/unavailable fallbacks on desktop & mobile', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const seed = parseInt(runId.slice(0, 2), 16);
    const octetA = (seed % 70) + 20;
    const octetB = ((seed + 23) % 70) + 100;
    const octetC = ((seed + 47) % 60) + 180;
    const origin = baseURL ?? 'http://127.0.0.1:3100';
    const viewport = isMobile ? { width: 393, height: 851 } : { width: 1280, height: 800 };

    const aliceUsername = `st2a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `st2b_${isMobile ? 'm' : 'd'}_${runId}`;
    const carolUsername = `st2c_${isMobile ? 'm' : 'd'}_${runId}`;
    const password = 'StoriesE2ePassword123!';

    // 1. Register Alice (author), Bob (accepted friend), and Carol (non-friend)
    await registerUser(page, `Alice Ring ${runId}`, aliceUsername, password, `198.51.100.${octetA}`);

    const bobContext = await browser.newContext({ baseURL: origin, viewport });
    const carolContext = await browser.newContext({ baseURL: origin, viewport });
    const anonContext = await browser.newContext({ baseURL: origin, viewport });
    const bobPage = await bobContext.newPage();
    const carolPage = await carolContext.newPage();
    const anonPage = await anonContext.newPage();

    const dbHandle = getDbHandle();
    try {
      await registerUser(bobPage, `Bob Friend ${runId}`, bobUsername, password, `198.51.100.${octetB}`);
      await registerUser(
        carolPage,
        `Carol Guest ${runId}`,
        carolUsername,
        password,
        `198.51.100.${octetC}`,
      );

      const [{ user: alice }, { user: bob }] = await Promise.all([
        page.request.get('/api/me').then((r) => r.json() as Promise<{ user: { id: string } }>),
        bobPage.request.get('/api/me').then((r) => r.json() as Promise<{ user: { id: string } }>),
      ]);

      // Make Alice and Bob accepted friends (Carol stays a non-friend!)
      const reqRes = await page.request.post('/api/friends/requests', {
        headers: { Origin: origin },
        data: { targetUserId: bob.id },
      });
      expect(reqRes.status()).toBe(201);
      const acceptRes = await bobPage.request.post(`/api/friends/requests/${alice.id}/accept`, {
        headers: { Origin: origin },
      });
      expect(acceptRes.status()).toBe(200);

      // Alice publishes a PUBLIC post & comments on it so Alice's avatar appears on Post Detail & Comments
      const postRes = await page.request.post('/api/posts', {
        headers: { Origin: origin },
        data: { content: `Alice feed post ${runId}`, visibility: 'PUBLIC', mediaAssetIds: [] },
      });
      expect(postRes.status()).toBe(201);
      const { post: alicePost } = (await postRes.json()) as { post: { id: string } };

      const commentRes = await page.request.post(`/api/posts/${alicePost.id}/comments`, {
        headers: { Origin: origin },
        data: { content: `Alice comment ${runId}` },
      });
      expect(commentRes.status()).toBe(201);
      const { comment: aliceComment } = (await commentRes.json()) as { comment: { id: string } };

      // =========================================================================
      // Scenario 8 & 9a: PRIVATE story — strictly author-only (denied to friend Bob,
      // non-friend Carol, and unauthenticated visitors; zero story rings leaked!)
      // =========================================================================
      const privateStoryRes = await page.request.post('/api/stories', {
        headers: { Origin: origin },
        data: {
          type: 'TEXT',
          visibility: 'PRIVATE',
          textContent: `Alice private diary ${runId}`,
          backgroundStyle: 'MIDNIGHT_SLATE',
        },
      });
      expect(privateStoryRes.status()).toBe(201);
      const { story: privateStory } = (await privateStoryRes.json()) as { story: { id: string } };

      // Alice sees her own unseen ring on her profile
      await page.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(page.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'unseen',
      );

      // Friend Bob CANNOT access Alice's PRIVATE story via API (403) and sees NO ring on Profile, Post, or Tray
      expect((await bobPage.request.get(`/api/stories/${privateStory.id}`)).status()).toBe(403);
      expect(
        (
          await bobPage.request.post(`/api/stories/${privateStory.id}/heart`, {
            headers: { Origin: origin },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await bobPage.request.post(`/api/stories/${privateStory.id}/reply`, {
            headers: { Origin: origin },
            data: { body: 'Sneaky reply' },
          })
        ).status(),
      ).toBe(403);

      await bobPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(bobPage.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'none',
      );
      await bobPage.goto('/', { waitUntil: 'load' });
      await expect(bobPage.getByTestId(`story-card-${aliceUsername}`)).toHaveCount(0);

      // Non-friend Carol CANNOT access Alice's PRIVATE story (403) and sees NO ring
      expect((await carolPage.request.get(`/api/stories/${privateStory.id}`)).status()).toBe(403);

      // Unauthenticated visitor sees NO ring on /u/[alice] and receives 401 on /api/stories/*
      expect((await anonPage.request.get(`/api/stories/${privateStory.id}`)).status()).toBe(401);
      await anonPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(anonPage.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'none',
      );

      // =========================================================================
      // Scenarios 6, 7 & 9b: PUBLIC stories — visible to BOTH friend Bob & non-friend Carol,
      // with blue/primary 'unseen' ring across Profile, Feed, Post/Comments, Search & Tray
      // =========================================================================
      const pubStory1Res = await page.request.post('/api/stories', {
        headers: { Origin: origin },
        data: {
          type: 'TEXT',
          visibility: 'PUBLIC',
          textContent: `Alice public morning ${runId}`,
          backgroundStyle: 'OCEAN_BLUE',
        },
      });
      expect(pubStory1Res.status()).toBe(201);
      const { story: pubStory1 } = (await pubStory1Res.json()) as { story: { id: string } };

      const pubStory2Res = await page.request.post('/api/stories', {
        headers: { Origin: origin },
        data: {
          type: 'TEXT',
          visibility: 'PUBLIC',
          textContent: `Alice public evening ${runId}`,
          backgroundStyle: 'SUNSET_CORAL',
        },
      });
      expect(pubStory2Res.status()).toBe(201);
      const { story: pubStory2 } = (await pubStory2Res.json()) as { story: { id: string } };

      // Unauthenticated visitor STILL sees strictly 'none' ring even with PUBLIC stories active
      await anonPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(anonPage.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'none',
      );

      // Scenario 7 & 9: Non-friend Carol sees Alice's blue/primary unseen ring on Profile, Post/Comment, & Search
      await carolPage.goto(`/posts/${alicePost.id}`, { waitUntil: 'load' });
      await expect(carolPage.getByTestId(`post-avatar-${alicePost.id}`)).toHaveAttribute(
        'data-story-ring',
        'unseen',
      );
      await expect(carolPage.getByTestId(`comment-avatar-${aliceComment.id}`)).toHaveAttribute(
        'data-story-ring',
        'unseen',
      );

      await carolPage.goto(`/search?tab=users&q=${encodeURIComponent(aliceUsername)}`, {
        waitUntil: 'load',
      });
      await expect(carolPage.getByTestId(`social-user-avatar-${aliceUsername}`)).toHaveAttribute(
        'data-story-ring',
        'unseen',
      );

      // Carol clicks Alice's ringed Profile avatar -> opens Alice's PUBLIC slideshow (only 2 PUBLIC stories, NOT the PRIVATE one!)
      await carolPage.goto(`/u/${aliceUsername}`, { waitUntil: 'load' });
      await expect(carolPage.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'unseen',
      );
      await carolPage.getByTestId('profile-story-avatar').click();
      await expect(carolPage.getByTestId('story-viewer')).toBeVisible({ timeout: 10_000 });
      await expect(carolPage.getByTestId('story-progress-segment')).toHaveCount(2);
      await expect(carolPage.getByTestId('story-text-canvas')).toContainText(
        `Alice public morning ${runId}`,
      );

      // Pause and advance to slide 2 so Carol views BOTH public stories -> profile ring transitions to 'seen'
      await carolPage.getByRole('button', { name: 'Pause story' }).click();
      await carolPage.keyboard.press('ArrowRight');
      await expect(carolPage.getByTestId('story-text-canvas')).toContainText(
        `Alice public evening ${runId}`,
      );
      if (isMobile) {
        await carolPage.getByRole('button', { name: 'Close viewer' }).click();
      } else {
        await carolPage.keyboard.press('Escape');
      }
      await expect(carolPage.getByTestId('story-viewer')).toHaveCount(0);
      await expect(carolPage.getByTestId('profile-story-avatar')).toHaveAttribute(
        'data-story-ring',
        'seen',
        { timeout: 10_000 },
      );

      // =========================================================================
      // Scenarios 6, 10, 11, 12, 13 & 14: Friend Bob views Alice's story from Story Tray,
      // toggles Heart reaction (no duplicates) -> Alice gets deduplicated STORY_HEART notification,
      // Bob replies directly -> auto-creates 1-on-1 Messenger DM with native clickable snapshot
      // + STORY_REPLY notification, and BOTH Bob & Alice verify Messenger rings & clickable snapshots!
      // =========================================================================
      await bobPage.goto('/', { waitUntil: 'load' });
      await expect(bobPage.getByTestId(`story-card-${aliceUsername}`)).toBeVisible({
        timeout: 15_000,
      });
      await expect(bobPage.getByTestId(`story-card-${aliceUsername}`)).toHaveAttribute(
        'data-ring',
        'unseen',
      );

      // Alice opens /notifications in parallel to verify real-time notification delivery
      await page.goto('/notifications', { waitUntil: 'load' });
      await page.waitForTimeout(500);

      // Bob opens Alice's story group from Story Tray
      await bobPage.getByTestId(`story-card-${aliceUsername}`).click();
      await expect(bobPage.getByTestId('story-viewer')).toBeVisible();
      await bobPage.getByRole('button', { name: 'Pause story' }).click();

      // Scenario 10: Heart toggle ON -> OFF -> ON (zero duplicates, heart count stays 1)
      const heartBtn = bobPage.getByTestId('story-heart-button');
      await expect(heartBtn).toHaveAttribute('data-hearted', 'false');
      await heartBtn.click();
      await expect(heartBtn).toHaveAttribute('data-hearted', 'true', { timeout: 10_000 });
      await expect(bobPage.getByTestId('story-heart-count')).toHaveText('1');

      await heartBtn.click();
      await expect(heartBtn).toHaveAttribute('data-hearted', 'false', { timeout: 10_000 });

      await heartBtn.click();
      await expect(heartBtn).toHaveAttribute('data-hearted', 'true', { timeout: 10_000 });
      await expect(bobPage.getByTestId('story-heart-count')).toHaveText('1');

      // Scenario 11: Alice receives strictly ONE deduplicated STORY_HEART notification linking to /stories/[pubStory1.id]
      const aliceNotifsRes = await page.request.get('/api/notifications?limit=20');
      expect(aliceNotifsRes.status()).toBe(200);
      const aliceNotifs = (await aliceNotifsRes.json()) as {
        items: Array<{ type: string; storyId: string | null; href: string }>;
      };
      const heartNotifs = aliceNotifs.items.filter(
        (n) => n.type === 'STORY_HEART' && n.storyId === pubStory1.id,
      );
      expect(heartNotifs).toHaveLength(1);
      expect(heartNotifs[0]?.href).toBe(`/stories/${pubStory1.id}`);

      // Scenario 12: Bob replies directly to Alice's slide 1 -> creates 1-on-1 DM + STORY_REPLY notification
      const replyText1 = `Love this morning vibe ${runId}!`;
      await bobPage.getByTestId('story-reply-input').fill(replyText1);
      await bobPage.getByTestId('story-reply-submit').click();
      await expect(bobPage.getByTestId('story-reply-sent-toast')).toBeVisible({ timeout: 10_000 });

      // Also reply to slide 2 so we can test expired vs deleted/unavailable snapshots side-by-side!
      await bobPage.keyboard.press('ArrowRight');
      await expect(bobPage.getByTestId('story-text-canvas')).toContainText(
        `Alice public evening ${runId}`,
      );
      const replyText2 = `Evening looks great ${runId}!`;
      await bobPage.getByTestId('story-reply-input').fill(replyText2);
      await bobPage.getByTestId('story-reply-submit').click();
      await expect(bobPage.getByTestId('story-reply-sent-toast')).toBeVisible({ timeout: 10_000 });

      // Click "View chat" inside the toast -> navigates straight to /messages?c=<dmId>
      await bobPage.getByTestId('story-reply-sent-toast').getByRole('link', { name: 'View chat' }).click();
      await expect(bobPage).toHaveURL(/\/messages\?c=/, { timeout: 15_000 });
      const dmId = new URL(bobPage.url()).searchParams.get('c')!;
      expect(dmId).toBeTruthy();

      // Verify Alice received STORY_REPLY notifications linking to /messages?c=<dmId>
      const aliceNotifsAfterReply = (await (
        await page.request.get('/api/notifications?limit=20')
      ).json()) as {
        items: Array<{ type: string; conversationId: string | null; href: string }>;
      };
      const replyNotif = aliceNotifsAfterReply.items.find(
        (n) => n.type === 'STORY_REPLY' && n.conversationId === dmId,
      );
      expect(replyNotif).toBeTruthy();
      expect(replyNotif?.href).toBe(`/messages?c=${dmId}`);

      // Scenario 9c (Messenger Rings) & Scenario 13 & 14 (Both participants see & click native snapshots):
      // Bob sees Alice's story ring in Messenger chat header (seen since Bob viewed both slides)
      await expect(bobPage.getByTestId('chat-thread-pane')).toBeVisible({ timeout: 15_000 });
      await expect(bobPage.getByTestId('active-chat-avatar')).toHaveAttribute(
        'data-story-ring',
        'seen',
      );
      await assertNoHorizontalOverflow(bobPage);

      // Check Messenger conversation list shows Alice's ring on desktop (or after back on mobile)
      if (!isMobile) {
        await expect(bobPage.getByTestId(`conversation-avatar-${dmId}`)).toHaveAttribute(
          'data-story-ring',
          'seen',
        );
      }

      // Clicking the ringed avatar in Chat Panel header opens Alice's slideshow overlay directly!
      await bobPage.getByTestId('active-chat-avatar').click();
      await expect(bobPage.getByTestId('story-viewer')).toBeVisible({ timeout: 10_000 });
      await bobPage.keyboard.press('Escape');
      await expect(bobPage.getByTestId('story-viewer')).toHaveCount(0);

      // Fetch message IDs for both story reply snapshots
      const msgsPayload = (await (
        await bobPage.request.get(`/api/conversations/${dmId}/messages?limit=20`)
      ).json()) as {
        items: Array<{ id: string; body: string }>;
      };
      const msg1 = msgsPayload.items.find((m) => m.body === replyText1)!;
      const msg2 = msgsPayload.items.find((m) => m.body === replyText2)!;
      expect(msg1).toBeTruthy();
      expect(msg2).toBeTruthy();

      // Both Bob (sender) AND Alice (story author) see the clickable native story snapshot and can open it!
      await expect(bobPage.getByTestId(`story-snapshot-link-${msg1.id}`)).toBeVisible({
        timeout: 10_000,
      });
      await bobPage.getByTestId(`story-snapshot-link-${msg1.id}`).click();
      await expect(bobPage).toHaveURL(new RegExp(`/stories/${pubStory1.id}`), { timeout: 15_000 });
      await expect(bobPage.getByTestId('story-viewer')).toBeVisible({ timeout: 15_000 });

      await page.goto(`/messages?c=${dmId}`, { waitUntil: 'load' });
      await expect(page.getByTestId(`story-snapshot-link-${msg1.id}`)).toBeVisible({
        timeout: 15_000,
      });
      await assertNoHorizontalOverflow(page);
      await page.getByTestId(`story-snapshot-link-${msg1.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/stories/${pubStory1.id}`), { timeout: 15_000 });
      await expect(page.getByTestId('story-viewer')).toBeVisible({ timeout: 15_000 });

      // =========================================================================
      // Scenario 15: Deterministic "Story expired" vs "Story unavailable" fallbacks
      // =========================================================================
      // Expire pubStory1 in PostgreSQL -> renders "Story expired"
      const expiredCreatedAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      const expiredAt = new Date(Date.now() - 60 * 60 * 1000);
      await dbHandle.db
        .update(stories)
        .set({ createdAt: expiredCreatedAt, expiresAt: expiredAt })
        .where(eq(stories.id, pubStory1.id));

      // Delete pubStory2 via API -> renders "Story unavailable" (and clears Bob's ring for Alice to 'none')
      const delRes = await page.request.delete(`/api/stories/${pubStory2.id}`, {
        headers: { Origin: origin },
      });
      expect(delRes.status()).toBe(200);

      await bobPage.goto(`/messages?c=${dmId}`, { waitUntil: 'load' });
      await expect(bobPage.getByTestId(`story-snapshot-expired-${msg1.id}`)).toContainText(
        'Story expired',
        { timeout: 15_000 },
      );
      await expect(bobPage.getByTestId(`story-snapshot-unavailable-${msg2.id}`)).toContainText(
        'Story unavailable',
        { timeout: 15_000 },
      );
      // Both active public stories are now gone -> Bob's chat header ring for Alice is 'none'
      // (even though Alice's PRIVATE story is still active!)
      await expect(bobPage.getByTestId('active-chat-avatar')).toHaveAttribute(
        'data-story-ring',
        'none',
      );
    } finally {
      await dbHandle.close();
      await bobContext.close();
      await carolContext.close();
      await anonContext.close();
    }
  });
});
