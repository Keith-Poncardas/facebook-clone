import { describe, expect, it } from 'vitest';
import {
  AppError,
  createStorySchema,
  ERROR_CODES,
  LIMITS,
  mediaUploadMetadataSchema,
  messageStorySnapshotSchema,
  realtimeMessagePayloadSchema,
  realtimeNotificationPayloadSchema,
  replyToStorySchema,
  STORY_BACKGROUNDS,
} from '../index.js';

const VALID_UUID = '0195b6c1-0000-7000-8000-000000000001';

describe('Story schemas, STORY_IMAGE metadata & AppError.gone', () => {
  it('accepts valid IMAGE-only stories and rejects captions or backgroundStyle on IMAGE stories', () => {
    const valid = createStorySchema.safeParse({
      type: 'IMAGE',
      visibility: 'PUBLIC',
      mediaAssetId: VALID_UUID,
    });
    expect(valid.success).toBe(true);

    // Captions / text overlays strictly forbidden on IMAGE stories
    const withCaption = createStorySchema.safeParse({
      type: 'IMAGE',
      visibility: 'PUBLIC',
      mediaAssetId: VALID_UUID,
      textContent: 'Not allowed caption',
    });
    expect(withCaption.success).toBe(false);

    const withBg = createStorySchema.safeParse({
      type: 'IMAGE',
      visibility: 'PRIVATE',
      mediaAssetId: VALID_UUID,
      backgroundStyle: 'OCEAN_BLUE',
    });
    expect(withBg.success).toBe(false);
  });

  it('accepts TEXT stories for all 3 background presets up to 280 chars and rejects >280 chars or mediaAssetId', () => {
    for (const bg of STORY_BACKGROUNDS) {
      const parsed = createStorySchema.safeParse({
        type: 'TEXT',
        visibility: 'PRIVATE',
        textContent: `  Hello from ${bg}  `,
        backgroundStyle: bg,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success && parsed.data.type === 'TEXT') {
        expect(parsed.data.textContent).toBe(`Hello from ${bg}`);
      }
    }

    expect(
      createStorySchema.safeParse({
        type: 'TEXT',
        visibility: 'PUBLIC',
        textContent: '   ',
        backgroundStyle: 'OCEAN_BLUE',
      }).success,
    ).toBe(false);

    expect(
      createStorySchema.safeParse({
        type: 'TEXT',
        visibility: 'PUBLIC',
        textContent: 'a'.repeat(LIMITS.STORY_TEXT_MAX_LENGTH + 1),
        backgroundStyle: 'SUNSET_CORAL',
      }).success,
    ).toBe(false);

    expect(
      createStorySchema.safeParse({
        type: 'TEXT',
        visibility: 'PUBLIC',
        textContent: 'Valid text',
        backgroundStyle: 'MIDNIGHT_SLATE',
        mediaAssetId: VALID_UUID,
      }).success,
    ).toBe(false);
  });

  it('validates STORY_IMAGE upload metadata (<= 4 MB, JPEG/PNG/WebP only, no GIF)', () => {
    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'STORY_IMAGE',
        mimeType: 'image/webp',
        byteSize: LIMITS.STORY_IMAGE_MAX_BYTES,
      }).success,
    ).toBe(true);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'STORY_IMAGE',
        mimeType: 'image/gif',
        byteSize: 1024,
      }).success,
    ).toBe(false);

    expect(
      mediaUploadMetadataSchema.safeParse({
        purpose: 'STORY_IMAGE',
        mimeType: 'image/jpeg',
        byteSize: LIMITS.STORY_IMAGE_MAX_BYTES + 1,
      }).success,
    ).toBe(false);
  });

  it('creates HTTP 410 GONE AppError cleanly', () => {
    const err = AppError.gone('This story has expired.');
    expect(err.statusCode).toBe(410);
    expect(err.code).toBe(ERROR_CODES.GONE);
    expect(err.message).toBe('This story has expired.');
  });

  it('validates replyToStorySchema (trimmed 1..2000 chars, optional clientRequestId, strict mode)', () => {
    const ok = replyToStorySchema.safeParse({
      body: '  Love this story!  ',
      clientRequestId: 'req_123-abc',
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.body).toBe('Love this story!');
      expect(ok.data.clientRequestId).toBe('req_123-abc');
    }

    expect(replyToStorySchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(
      replyToStorySchema.safeParse({
        body: 'a'.repeat(LIMITS.MESSAGE_BODY_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      replyToStorySchema.safeParse({
        body: 'Valid',
        clientRequestId: 'invalid space!',
      }).success,
    ).toBe(false);
    // Strict mode blocks injected attachment fields
    expect(
      replyToStorySchema.safeParse({
        body: 'Valid',
        attachmentUrl: 'https://evil.example/a.png',
      }).success,
    ).toBe(false);
  });

  it('validates extended realtime message snapshot & story notification schemas', () => {
    const snapshot = messageStorySnapshotSchema.safeParse({
      status: 'available',
      storyId: VALID_UUID,
      authorId: VALID_UUID,
      authorName: 'Alice',
      authorUsername: 'alice',
      type: 'TEXT',
      imageUrl: null,
      textContent: 'Sunset vibes',
      backgroundStyle: 'SUNSET_CORAL',
      expiresAt: '2026-12-05T01:00:00.000Z',
    });
    expect(snapshot.success).toBe(true);

    const rtMsg = realtimeMessagePayloadSchema.safeParse({
      id: VALID_UUID,
      conversationId: VALID_UUID,
      senderId: VALID_UUID,
      senderName: 'Bob',
      senderUsername: 'bob',
      senderImage: null,
      body: 'Awesome!',
      hasStorySnapshot: true,
      storySnapshot: snapshot.success ? snapshot.data : null,
      createdAt: '2026-12-04T01:00:00.000Z',
    });
    expect(rtMsg.success).toBe(true);

    const rtNotif = realtimeNotificationPayloadSchema.safeParse({
      id: VALID_UUID,
      recipientId: VALID_UUID,
      actorId: VALID_UUID,
      actorName: 'Bob',
      actorUsername: 'bob',
      actorImage: null,
      type: 'STORY_REPLY',
      postId: null,
      commentId: null,
      storyId: VALID_UUID,
      conversationId: VALID_UUID,
      storyExcerpt: 'Awesome!',
      isRead: false,
      createdAt: '2026-12-04T01:00:00.000Z',
    });
    expect(rtNotif.success).toBe(true);
  });
});
