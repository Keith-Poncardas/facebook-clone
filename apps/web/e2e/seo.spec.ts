import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe('Dynamic SEO Metadata, Open Graph, Canonical URLs, Sitemap & Robots E2E (P6-S1)', () => {
  test('renders accurate SSR metadata, canonical URLs, robots.txt, and sitemap.xml while enforcing strict privacy boundaries', async ({
    browser,
    page,
    baseURL,
  }, testInfo) => {
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const octet = (parseInt(runId.slice(0, 2), 16) % 220) + 20;

    const aliceUsername = `p6s1_${isMobile ? 'm' : 'd'}_${runId}`;
    const aliceEmail = `${aliceUsername}@private-crawler-check.example.com`;
    const aliceName = `Alice SEO ${runId}`;
    const aliceBio = `Photographer and writer sharing public updates ${runId}.`;
    const password = 'SeoE2ePassword123!';

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Register Alice and populate a public bio
    await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octet}` });
    await page.goto('/auth/sign-up', { waitUntil: 'load' });
    await page.getByLabel('Display name').fill(aliceName);
    await page.getByLabel('Username').fill(aliceUsername);
    await page.getByLabel('Email').fill(aliceEmail);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /create account/i }).click();
    await expect(page).toHaveURL(/\/feed/, { timeout: 15_000 });

    const profilePatchRes = await page.request.patch('/api/me/profile', {
      headers: { Origin: baseURL ?? 'http://127.0.0.1:3100' },
      data: { name: aliceName, bio: aliceBio },
    });
    expect(profilePatchRes.status()).toBe(200);

    // 2. Create PUBLIC, FRIENDS, and ONLY_ME posts + a comment on the PUBLIC post
    const publicText = `Public SEO discovery story ${runId}`;
    const friendsText = `Friends-only secret story ${runId}`;
    const onlyMeText = `Only-me private journal ${runId}`;

    const createPost = async (content: string, visibility: 'PUBLIC' | 'FRIENDS' | 'ONLY_ME') => {
      const res = await page.request.post('/api/posts', {
        headers: { Origin: baseURL ?? 'http://127.0.0.1:3100' },
        data: { content, visibility, mediaAssetIds: [] },
      });
      expect(res.status()).toBe(201);
      const body = (await res.json()) as { post: { id: string } };
      return body.post.id;
    };

    const publicPostId = await createPost(publicText, 'PUBLIC');
    const friendsPostId = await createPost(friendsText, 'FRIENDS');
    const onlyMePostId = await createPost(onlyMeText, 'ONLY_ME');

    const commentRes = await page.request.post(`/api/posts/${publicPostId}/comments`, {
      headers: { Origin: baseURL ?? 'http://127.0.0.1:3100' },
      data: { content: `Public comment ${runId}` },
    });
    expect(commentRes.status()).toBe(201);
    const commentBody = (await commentRes.json()) as { comment: { id: string } };
    const commentId = commentBody.comment.id;

    // 3. Authenticated owner visiting ONLY_ME post gets noindex, nofollow with zero OG/canonical leakage
    await page.goto(`/posts/${onlyMePostId}`, { waitUntil: 'load' });
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex,\s*nofollow/i);
    await expect(page.locator('meta[property="og:description"]')).toHaveCount(0);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);

    // 4. Open a fresh unauthenticated crawler context
    const crawlerContext = await browser.newContext();
    try {
      const crawlerPage = await crawlerContext.newPage();

      // 4a. /robots.txt
      const robotsRes = await crawlerContext.request.get(`${baseURL}/robots.txt`);
      expect(robotsRes.status()).toBe(200);
      const robotsText = await robotsRes.text();
      expect(robotsText).toMatch(/User-Agent:\s*\*/i);
      expect(robotsText).toMatch(/Allow:\s*\//i);
      for (const blocked of [
        '/feed',
        '/friends',
        '/messages',
        '/notifications',
        '/search',
        '/settings',
        '/api',
        '/auth',
      ]) {
        expect(robotsText).toContain(`Disallow: ${blocked}`);
      }
      expect(robotsText).toMatch(/Sitemap:\s*https?:\/\/.+\/sitemap\.xml/i);

      // 4b. /sitemap.xml
      const sitemapRes = await crawlerContext.request.get(`${baseURL}/sitemap.xml`);
      expect(sitemapRes.status()).toBe(200);
      const sitemapXml = await sitemapRes.text();
      expect(sitemapXml).toContain('<urlset');
      expect(sitemapXml).toContain(`/u/${aliceUsername}</loc>`);
      expect(sitemapXml).toContain(`/posts/${publicPostId}</loc>`);
      expect(sitemapXml).not.toContain(friendsPostId);
      expect(sitemapXml).not.toContain(onlyMePostId);
      expect(sitemapXml).not.toContain(aliceEmail);
      expect(sitemapXml).not.toContain('/feed</loc>');
      expect(sitemapXml).not.toContain('/messages</loc>');
      expect(sitemapXml).not.toContain('/notifications</loc>');
      expect(sitemapXml).not.toContain('/settings</loc>');

      // 4c. Public Homepage (/)
      const homeRes = await crawlerPage.goto('/', { waitUntil: 'load' });
      expect(homeRes?.status()).toBe(200);
      await expect(crawlerPage).toHaveTitle(/SocialBook/);
      await expect(crawlerPage.locator('meta[name="description"]')).toHaveAttribute('content', /SocialBook/i);
      await expect(crawlerPage.locator('meta[property="og:title"]')).toHaveAttribute('content', /SocialBook/i);
      await expect(crawlerPage.locator('link[rel="canonical"]')).toHaveAttribute('href', /^https?:\/\/.+\/?$/);
      await expect(crawlerPage.locator('meta[name="robots"]')).toHaveAttribute('content', /index,\s*follow/i);
      await expect(crawlerPage.locator('header nav')).toBeVisible();
      await expect(crawlerPage.locator('main h1')).toBeVisible();

      // 4d. Public Profile (/u/[username]) including mixed-case canonicalization & zero email leak
      const profileSsrRes = await crawlerContext.request.get(`${baseURL}/u/${aliceUsername.toUpperCase()}`);
      expect(profileSsrRes.status()).toBe(200);
      const profileSsrHtml = await profileSsrRes.text();
      expect(profileSsrHtml).not.toContain(aliceEmail);
      expect(profileSsrHtml).not.toContain(friendsText);
      expect(profileSsrHtml).not.toContain(onlyMeText);
      expect(profileSsrHtml).toContain(publicText);

      await crawlerPage.goto(`/u/${aliceUsername.toUpperCase()}`, { waitUntil: 'load' });
      await expect(crawlerPage).toHaveTitle(new RegExp(`${aliceName}.*@${aliceUsername}.*SocialBook`));
      await expect(crawlerPage.locator('meta[name="description"]')).toHaveAttribute('content', aliceBio);
      await expect(crawlerPage.locator('meta[property="og:type"]')).toHaveAttribute('content', 'profile');
      await expect(crawlerPage.locator('meta[property="og:url"]')).toHaveAttribute(
        'content',
        new RegExp(`/u/${aliceUsername}$`),
      );
      await expect(crawlerPage.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        new RegExp(`/u/${aliceUsername}$`),
      );
      await expect(crawlerPage.locator('meta[name="robots"]')).toHaveAttribute('content', /index,\s*follow/i);
      await expect(crawlerPage.locator('main h1')).toHaveText(aliceName);
      await expect(crawlerPage.locator('main section[aria-label="Profile posts"] article')).toHaveCount(1);

      // Missing profile -> 404 + noindex, nofollow
      const missingProfileRes = await crawlerPage.goto(`/u/nonexistent_seo_${runId}`, {
        waitUntil: 'load',
      });
      expect(missingProfileRes?.status()).toBe(404);
      await expect(
        crawlerPage.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
      ).toHaveCount(1);

      // 4e. PUBLIC Post (/posts/[id]?comment=...) strips query params in canonical and emits article OG
      const postSsrRes = await crawlerContext.request.get(
        `${baseURL}/posts/${publicPostId}?comment=${commentId}`,
      );
      expect(postSsrRes.status()).toBe(200);
      const postSsrHtml = await postSsrRes.text();
      expect(postSsrHtml).not.toContain(aliceEmail);

      await crawlerPage.goto(`/posts/${publicPostId}?comment=${commentId}`, { waitUntil: 'load' });
      const postTitle = await crawlerPage.title();
      expect(postTitle).toBe(`${aliceName} (@${aliceUsername}) on SocialBook`);
      expect(postTitle).not.toContain('| SocialBook');
      await expect(crawlerPage.locator('meta[name="description"]')).toHaveAttribute('content', publicText);
      await expect(crawlerPage.locator('meta[property="og:type"]')).toHaveAttribute('content', 'article');
      await expect(crawlerPage.locator('meta[property="article:published_time"]')).toHaveAttribute(
        'content',
        /.+/,
      );
      const postCanonical = await crawlerPage.locator('link[rel="canonical"]').getAttribute('href');
      expect(postCanonical).toMatch(new RegExp(`/posts/${publicPostId}$`));
      expect(postCanonical).not.toContain('comment=');
      await expect(crawlerPage.locator('meta[name="robots"]')).toHaveAttribute('content', /index,\s*follow/i);
      await expect(crawlerPage.locator('main h1')).toHaveCount(1);
      await expect(crawlerPage.locator('main article time')).toHaveCount(1);

      // 4f. Non-public posts return 404 + noindex, nofollow with zero content leakage
      for (const [privatePostId, secretText] of [
        [friendsPostId, friendsText],
        [onlyMePostId, onlyMeText],
      ] as const) {
        const res = await crawlerPage.goto(`/posts/${privatePostId}`, { waitUntil: 'load' });
        expect(res?.status()).toBe(404);
        await expect(
          crawlerPage.locator('meta[name="robots"][content*="noindex"][content*="nofollow"]'),
        ).toHaveCount(1);
        const bodyText = await crawlerPage.locator('body').innerText();
        expect(bodyText).not.toContain(secretText);
      }

      // 4g. Auth routes emit noindex, nofollow
      for (const authPath of ['/auth/sign-in', '/auth/sign-up']) {
        const res = await crawlerPage.goto(authPath, { waitUntil: 'load' });
        expect(res?.status()).toBe(200);
        await expect(crawlerPage.locator('meta[name="robots"]')).toHaveAttribute(
          'content',
          /noindex,\s*nofollow/i,
        );
      }

      // 4h. Authenticated-only routes redirect crawlers to sign-in
      for (const protectedPath of ['/feed', '/messages', '/notifications', '/settings']) {
        await crawlerPage.goto(protectedPath, { waitUntil: 'load' });
        await expect(crawlerPage).toHaveURL(/\/auth\/sign-in/);
      }
    } finally {
      await crawlerContext.close();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
