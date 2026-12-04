import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { io } from 'socket.io-client';

const REALTIME_PORT = Number(process.env.PLAYWRIGHT_REALTIME_PORT || 4000);
const REALTIME_URL = `http://127.0.0.1:${REALTIME_PORT}`;

function expectSocketRejected(
  url: string,
  options: Parameters<typeof io>[1],
): Promise<Error> {
  return new Promise((resolve, reject) => {
    const socket = io(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 5_000,
      ...options,
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out waiting for realtime server to reject unauthorized socket'));
    }, 6_000);

    socket.on('connect', () => {
      clearTimeout(timer);
      socket.disconnect();
      reject(new Error('Expected unauthorized socket connection to be rejected, but it connected'));
    });

    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      resolve(err);
    });
  });
}

test.describe('Security Hardening & Authorization Boundaries E2E (P6-S2)', () => {
  test('verifies security headers, unauth isolation, CSRF, magic-byte uploads, authorization & reply-lock bypasses, realtime CORS/auth, and rate limiting', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const origin = baseURL ?? 'http://127.0.0.1:3100';
    const isMobile = testInfo.project.name === 'mobile-chromium';
    const runId = randomUUID().slice(0, 8);
    const seed = parseInt(runId.slice(0, 2), 16);
    const octetA = (seed % 70) + 10;
    const octetB = ((seed + 19) % 70) + 90;
    const octetRl = ((seed + 37) % 70) + 170;

    const aliceUsername = `sec_a_${isMobile ? 'm' : 'd'}_${runId}`;
    const bobUsername = `sec_b_${isMobile ? 'm' : 'd'}_${runId}`;
    const aliceEmail = `${aliceUsername}@security-e2e.example.com`;
    const bobEmail = `${bobUsername}@security-e2e.example.com`;
    const password = 'SecurityE2ePassword123!';

    // 1. Security HTTP headers & absence of X-Powered-By across public, API, and SEO endpoints
    const anonContext = await browser.newContext({ baseURL: origin });
    try {
      for (const route of ['/', '/api/health', '/robots.txt', '/sitemap.xml']) {
        const res = await anonContext.request.get(route);
        expect(res.status(), `${route} should return 200`).toBe(200);
        const headers = res.headers();
        expect(headers['x-powered-by'], `${route} must omit x-powered-by`).toBeUndefined();
        expect(headers['content-security-policy']).toContain("default-src 'self'");
        expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
        expect(headers['x-frame-options']).toBe('DENY');
        expect(headers['x-content-type-options']).toBe('nosniff');
        expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
        expect(headers['permissions-policy']).toContain('camera=()');
      }

      // 2. Unauthenticated API isolation (HTTP 401 + Cache-Control: no-store)
      const unauthChecks: Array<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string }> = [
        { method: 'GET', path: '/api/feed' },
        { method: 'POST', path: '/api/posts' },
        { method: 'POST', path: '/api/uploads' },
        { method: 'GET', path: '/api/conversations' },
        { method: 'GET', path: '/api/notifications' },
        { method: 'POST', path: '/api/realtime/token' },
        { method: 'PATCH', path: '/api/me/profile' },
        { method: 'DELETE', path: '/api/me/account' },
      ];

      for (const check of unauthChecks) {
        const res = await anonContext.request.fetch(check.path, {
          method: check.method,
          headers: check.method === 'GET' ? undefined : { Origin: origin },
          data: check.method === 'GET' ? undefined : {},
        });
        expect(res.status(), `${check.method} ${check.path} must return 401`).toBe(401);
        expect(res.headers()['cache-control']).toBe('no-store');
      }

      // 3. Realtime service health + unauthenticated/forged/disallowed-origin Socket.IO rejections
      const rtHealth = await anonContext.request.get(`${REALTIME_URL}/health`);
      expect(rtHealth.status()).toBe(200);
      const rtHealthJson = (await rtHealth.json()) as { status: string };
      expect(rtHealthJson.status).toBe('ok');

      await expectSocketRejected(REALTIME_URL, {
        extraHeaders: { origin },
      });
      await expectSocketRejected(REALTIME_URL, {
        auth: { token: 'forged.invalid.token' },
        extraHeaders: { origin },
      });
      await expectSocketRejected(REALTIME_URL, {
        auth: { token: 'forged.invalid.token' },
        extraHeaders: { origin: 'https://evil.example.com' },
      });

      // 4. Redis-backed brute-force sign-in rate limit (HTTP 429 + Retry-After)
      const rlIp = `203.0.113.${octetRl}`;
      let rateLimitedStatus = 0;
      let retryAfterHeader: string | undefined;
      let rateLimitedBody = '';
      for (let attempt = 0; attempt < 13; attempt += 1) {
        const res = await anonContext.request.post('/api/auth/sign-in/email', {
          headers: {
            Origin: origin,
            'x-forwarded-for': rlIp,
          },
          data: {
            email: `nobody_${runId}@security-e2e.example.com`,
            password: 'WrongPassword123!',
          },
        });
        if (res.status() === 429) {
          rateLimitedStatus = res.status();
          retryAfterHeader = res.headers()['retry-after'];
          rateLimitedBody = await res.text();
          break;
        }
      }
      expect(rateLimitedStatus).toBe(429);
      expect(Number(retryAfterHeader)).toBeGreaterThan(0);
      expect(rateLimitedBody).not.toContain('at ');
      expect(rateLimitedBody).not.toContain('redis://');
    } finally {
      await anonContext.close();
    }

    // 5. Register Alice and Bob in isolated authenticated browser contexts
    const aliceContext = await browser.newContext({ baseURL: origin });
    const bobContext = await browser.newContext({ baseURL: origin });
    try {
      const alicePage = await aliceContext.newPage();
      const bobPage = await bobContext.newPage();

      await alicePage.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octetA}` });
      await alicePage.goto('/auth/sign-up', { waitUntil: 'load' });
      await alicePage.getByLabel('Display name').fill('Alice Security');
      await alicePage.getByLabel('Username').fill(aliceUsername);
      await alicePage.getByLabel('Email').fill(aliceEmail);
      await alicePage.getByLabel('Password').fill(password);
      await alicePage.getByRole('button', { name: /create account/i }).click();
      await expect(alicePage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

      await bobPage.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${octetB}` });
      await bobPage.goto('/auth/sign-up', { waitUntil: 'load' });
      await bobPage.getByLabel('Display name').fill('Bob Attacker');
      await bobPage.getByLabel('Username').fill(bobUsername);
      await bobPage.getByLabel('Email').fill(bobEmail);
      await bobPage.getByLabel('Password').fill(password);
      await bobPage.getByRole('button', { name: /create account/i }).click();
      await expect(bobPage).toHaveURL(/^https?:\/\/[^/]+\/$/, { timeout: 15_000 });

      const aliceMe = (await (await aliceContext.request.get('/api/me')).json()) as {
        user: { id: string };
      };
      const bobMe = (await (await bobContext.request.get('/api/me')).json()) as {
        user: { id: string };
      };

      // 6. Cross-origin CSRF protection on authenticated mutations (HTTP 403)
      const csrfEndpoints: Array<{ method: 'POST' | 'PATCH' | 'DELETE'; path: string }> = [
        { method: 'POST', path: '/api/posts' },
        { method: 'PATCH', path: '/api/me/profile' },
        { method: 'POST', path: '/api/uploads' },
        { method: 'POST', path: '/api/conversations/group' },
        { method: 'DELETE', path: '/api/me/account' },
      ];
      for (const ep of csrfEndpoints) {
        const res = await aliceContext.request.fetch(ep.path, {
          method: ep.method,
          headers: { Origin: 'https://evil.example.com' },
          data: {},
        });
        expect(res.status(), `CSRF ${ep.method} ${ep.path} must return 403`).toBe(403);
      }

      // 7. Server-side magic-byte & avatar-purpose upload validation before Cloudinary
      const spoofedRes = await aliceContext.request.post('/api/uploads', {
        headers: { Origin: origin },
        multipart: {
          purpose: 'POST_IMAGE',
          file: {
            name: 'evil.jpg',
            mimeType: 'image/jpeg',
            buffer: Buffer.from('<html><script>alert("xss")</script></html>', 'utf8'),
          },
        },
      });
      expect([400, 415]).toContain(spoofedRes.status());
      const spoofedText = await spoofedRes.text();
      expect(spoofedText).not.toContain('CLOUDINARY_API_SECRET');

      const gifAvatarRes = await aliceContext.request.post('/api/uploads', {
        headers: { Origin: origin },
        multipart: {
          purpose: 'AVATAR',
          file: {
            name: 'anim.gif',
            mimeType: 'image/gif',
            buffer: Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary'),
          },
        },
      });
      expect([400, 415]).toContain(gifAvatarRes.status());

      // 8. Authorization & direct API bypass isolation (posts, shares, subtree reply-lock, messaging, notifications)
      const alicePublicPostRes = await aliceContext.request.post('/api/posts', {
        headers: { Origin: origin },
        data: { content: `Alice public post ${runId}`, visibility: 'PUBLIC', mediaAssetIds: [] },
      });
      expect(alicePublicPostRes.status()).toBe(201);
      const publicPostId = ((await alicePublicPostRes.json()) as { post: { id: string } }).post.id;

      const alicePrivatePostRes = await aliceContext.request.post('/api/posts', {
        headers: { Origin: origin },
        data: { content: `Alice private post ${runId}`, visibility: 'ONLY_ME', mediaAssetIds: [] },
      });
      expect(alicePrivatePostRes.status()).toBe(201);
      const privatePostId = ((await alicePrivatePostRes.json()) as { post: { id: string } }).post.id;

      // Bob cannot edit, delete, or reshare Alice's posts
      const bobEditRes = await bobContext.request.patch(`/api/posts/${publicPostId}`, {
        headers: { Origin: origin },
        data: { content: 'Hacked by Bob' },
      });
      expect(bobEditRes.status()).toBe(403);

      const bobDeleteRes = await bobContext.request.delete(`/api/posts/${publicPostId}`, {
        headers: { Origin: origin },
      });
      expect(bobDeleteRes.status()).toBe(403);

      const bobSharePrivateRes = await bobContext.request.post(`/api/posts/${privatePostId}/share`, {
        headers: { Origin: origin },
        data: { content: 'Attempting to share private post' },
      });
      expect([403, 404]).toContain(bobSharePrivateRes.status());

      // Subtree reply-lock direct API bypass test (Level-1 locked -> Level-1 AND Level-2 reply blocked with 403)
      const rootCommentRes = await aliceContext.request.post(`/api/posts/${publicPostId}/comments`, {
        headers: { Origin: origin },
        data: { content: `Alice root comment ${runId}` },
      });
      expect(rootCommentRes.status()).toBe(201);
      const rootCommentId = ((await rootCommentRes.json()) as { comment: { id: string } }).comment.id;

      const bobReplyRes = await bobContext.request.post(`/api/posts/${publicPostId}/comments`, {
        headers: { Origin: origin },
        data: { content: `Bob level-2 reply ${runId}`, parentCommentId: rootCommentId },
      });
      expect(bobReplyRes.status()).toBe(201);
      const level2ReplyId = ((await bobReplyRes.json()) as { comment: { id: string } }).comment.id;

      const lockRes = await aliceContext.request.patch(
        `/api/comments/${rootCommentId}/replies-disabled`,
        {
          headers: { Origin: origin },
          data: { repliesDisabled: true },
        },
      );
      expect(lockRes.status()).toBe(200);

      // Direct API bypass against locked root comment -> 403
      const bypassRootRes = await bobContext.request.post(`/api/posts/${publicPostId}/comments`, {
        headers: { Origin: origin },
        data: { content: 'Bypass root', parentCommentId: rootCommentId },
      });
      expect(bypassRootRes.status()).toBe(403);

      // Direct API bypass against Level-2 descendant of locked root comment -> 403
      const bypassDescendantRes = await bobContext.request.post(
        `/api/posts/${publicPostId}/comments`,
        {
          headers: { Origin: origin },
          data: { content: 'Bypass subtree child', parentCommentId: level2ReplyId },
        },
      );
      expect(bypassDescendantRes.status()).toBe(403);

      // Messaging non-member & post-kick isolation + strict text-only enforcement
      const groupRes = await aliceContext.request.post('/api/conversations/group', {
        headers: { Origin: origin },
        data: { name: `Alice Private Group ${runId}`, memberIds: [bobMe.user.id] },
      });
      expect(groupRes.status()).toBe(201);
      const groupId = ((await groupRes.json()) as { conversation: { id: string } }).conversation.id;

      // Text-only messaging strictly rejects unexpected attachment keys (400)
      const attachmentRejectRes = await aliceContext.request.post(
        `/api/conversations/${groupId}/messages`,
        {
          headers: { Origin: origin },
          data: { body: 'Look at this file', attachmentUrl: 'https://evil.example.com/a.jpg' },
        },
      );
      expect(attachmentRejectRes.status()).toBe(400);

      // Alice removes Bob; Bob is immediately denied history read & message send (403)
      const kickRes = await aliceContext.request.delete(
        `/api/conversations/${groupId}/members/${bobMe.user.id}`,
        {
          headers: { Origin: origin },
        },
      );
      expect(kickRes.status()).toBe(200);

      const bobReadConvRes = await bobContext.request.get(`/api/conversations/${groupId}/messages`);
      expect(bobReadConvRes.status()).toBe(403);

      const bobSendConvRes = await bobContext.request.post(
        `/api/conversations/${groupId}/messages`,
        {
          headers: { Origin: origin },
          data: { body: 'Unauthorized intrusion' },
        },
      );
      expect(bobSendConvRes.status()).toBe(403);

      // Cross-user notification ownership check (Bob triggers a notification for Alice, then Bob tries to mark it read)
      const bobFollowRes = await bobContext.request.post('/api/follows', {
        headers: { Origin: origin },
        data: { targetUserId: aliceMe.user.id },
      });
      expect(bobFollowRes.status()).toBe(201);

      const aliceNotifsRes = await aliceContext.request.get('/api/notifications');
      expect(aliceNotifsRes.status()).toBe(200);
      const aliceNotifs = (await aliceNotifsRes.json()) as { items: Array<{ id: string }> };
      expect(aliceNotifs.items.length).toBeGreaterThan(0);
      const aliceNotifId = aliceNotifs.items[0]!.id;

      const bobMarkAliceNotifRes = await bobContext.request.patch(
        `/api/notifications/${aliceNotifId}/read`,
        {
          headers: { Origin: origin },
        },
      );
      expect([403, 404]).toContain(bobMarkAliceNotifRes.status());

      // Realtime server rejects valid-token connection from disallowed origin
      const tokenRes = await aliceContext.request.post('/api/realtime/token', {
        headers: { Origin: origin },
      });
      expect(tokenRes.status()).toBe(200);
      const { token } = (await tokenRes.json()) as { token: string };
      await expectSocketRejected(REALTIME_URL, {
        auth: { token },
        extraHeaders: { origin: 'https://evil.example.com' },
      });

      // 9. Sanitized error payloads on malformed UUIDs / invalid JSON
      const badUuidRes = await aliceContext.request.get('/api/posts/not-a-valid-uuid');
      expect([400, 404]).toContain(badUuidRes.status());
      const badUuidText = await badUuidRes.text();
      expect(badUuidText).not.toContain('at ');
      expect(badUuidText).not.toContain('SELECT ');
      expect(badUuidText).not.toContain(bobMe.user.id);
    } finally {
      await Promise.all([aliceContext.close(), bobContext.close()]);
    }
  });
});
