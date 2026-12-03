import { AppError, LIMITS } from '@repo/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ActiveSession } from '../auth-guards';
import {
  createConversationMessagesPostHandler,
  createConversationsGetHandler,
  createDirectConversationPostHandler,
  createGroupConversationPostHandler,
  createGroupMemberDeleteHandler,
} from '../messaging-route-handlers';
import { type MessageDto } from '../messaging-types';

const USER_ID = '019501a0-0000-7000-8000-000000000001';
const OTHER_ID = '019501a0-0000-7000-8000-000000000002';
const CONV_ID = '019501a0-0000-7000-8000-000000000010';
const MSG_ID = '019501a0-0000-7000-8000-000000000099';

const MOCK_SESSION: ActiveSession = {
  user: {
    id: USER_ID,
    name: 'Alice Example',
    username: 'alice_ex',
    email: 'alice@example.com',
    image: null,
    bio: null,
    themePreference: 'system',
  },
  session: {
    id: '019501a0-0000-7000-8000-000000000050',
    userId: USER_ID,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    expiresAt: new Date('2026-12-09T00:00:00Z'),
  },
};

const ALLOWED_RATE_LIMIT = {
  allowed: true,
  limit: 60,
  remaining: 59,
  resetAt: Math.floor(Date.now() / 1000) + 60,
  retryAfterSeconds: 0,
};

describe('messaging route handlers', () => {
  it('returns 401 when unauthenticated on GET /api/conversations', async () => {
    const handler = createConversationsGetHandler({
      requireSession: async () => {
        throw AppError.unauthorized();
      },
    });

    const response = await handler(new Request('http://localhost:3000/api/conversations'));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects cross-origin CSRF attempts with 403 on POST /api/conversations/[id]/messages', async () => {
    const sendMessage = vi.fn();
    const handler = createConversationMessagesPostHandler({
      assertOrigin: () => {
        throw AppError.forbidden('Cross-origin request rejected.');
      },
      requireSession: async () => MOCK_SESSION,
      rateLimit: async () => ALLOWED_RATE_LIMIT,
      sendMessage,
    });

    const response = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'Hello' }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );

    expect(response.status).toBe(403);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('rejects multipart/form-data file uploads with 415 Unsupported Media Type', async () => {
    const sendMessage = vi.fn();
    const handler = createConversationMessagesPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
      rateLimit: async () => ALLOWED_RATE_LIMIT,
      sendMessage,
    });

    const response = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=---test' },
        body: '-----test\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n\r\nPNG\r\n-----test--',
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );

    expect(response.status).toBe(415);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('strictly rejects attachment/file keys and >2000-char messages with 400 Validation Error', async () => {
    const sendMessage = vi.fn();
    const handler = createConversationMessagesPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
      rateLimit: async () => ALLOWED_RATE_LIMIT,
      sendMessage,
    });

    const attachmentResponse = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          body: 'Look at this image',
          attachments: ['https://example.com/pic.png'],
        }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );
    expect(attachmentResponse.status).toBe(400);

    const emptyResponse = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '    ' }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );
    expect(emptyResponse.status).toBe(400);

    const tooLongResponse = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'x'.repeat(LIMITS.MESSAGE_BODY_MAX_LENGTH + 1) }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );
    expect(tooLongResponse.status).toBe(400);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('enforces messagesSend rate limit returning 429 with Retry-After and X-RateLimit headers', async () => {
    const sendMessage = vi.fn();
    const handler = createConversationMessagesPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
      rateLimit: async () => ({
        allowed: false,
        limit: 60,
        remaining: 0,
        resetAt: Math.floor(Date.now() / 1000) + 45,
        retryAfterSeconds: 45,
      }),
      sendMessage,
    });

    const response = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: 'Hello' }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('45');
    expect(response.headers.get('x-ratelimit-limit')).toBe('60');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('persists valid text message with 201 Created, Cache-Control: no-store, and rate-limit headers', async () => {
    const createdMessage: MessageDto = {
      id: MSG_ID,
      conversationId: CONV_ID,
      senderId: USER_ID,
      sender: {
        id: USER_ID,
        name: 'Alice Example',
        username: 'alice_ex',
        image: null,
      },
      senderDisplayName: 'Alice Example',
      body: 'Hello team!',
      createdAt: '2026-12-02T10:30:00.000Z',
    };

    const sendMessage = vi.fn(async () => createdMessage);
    const handler = createConversationMessagesPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
      rateLimit: async () => ALLOWED_RATE_LIMIT,
      sendMessage,
    });

    const response = await handler(
      new Request(`http://localhost:3000/api/conversations/${CONV_ID}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ body: '  Hello team!  ' }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) },
    );

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-ratelimit-remaining')).toBe('59');
    expect(sendMessage).toHaveBeenCalledWith(
      CONV_ID,
      {
        id: USER_ID,
        name: 'Alice Example',
        username: 'alice_ex',
        image: null,
      },
      { body: 'Hello team!' },
    );
    const payload = (await response.json()) as { message: MessageDto };
    expect(payload.message.id).toBe(MSG_ID);
  });

  it('validates UUID parameters and rejects >49 group memberIds at schema layer', async () => {
    const deleteHandler = createGroupMemberDeleteHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
    });

    const badUuidResponse = await deleteHandler(
      new Request('http://localhost:3000/api/conversations/not-a-uuid/members/bad', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'not-a-uuid', userId: OTHER_ID }) },
    );
    expect(badUuidResponse.status).toBe(400);

    const createGroupHandler = createGroupConversationPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
    });
    const fiftyOthers = Array.from(
      { length: 50 },
      (_, idx) => `019501a0-0000-7000-8000-${String(idx + 100).padStart(12, '0')}`,
    );
    const overCapResponse = await createGroupHandler(
      new Request('http://localhost:3000/api/conversations/group', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Big Group', memberIds: fiftyOthers }),
      }),
    );
    expect(overCapResponse.status).toBe(400);

    const directHandler = createDirectConversationPostHandler({
      assertOrigin: () => undefined,
      requireSession: async () => MOCK_SESSION,
    });
    const badDirectResponse = await directHandler(
      new Request('http://localhost:3000/api/conversations/direct', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ recipientId: 'not-a-uuid' }),
      }),
    );
    expect(badDirectResponse.status).toBe(400);
  });
});
