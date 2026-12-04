import { AppError, LIMITS } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import {
  detectImageMimeFromMagicBytes,
  validateImageUpload,
} from '@/lib/media-validation';

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const GIF89A_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00]);
const GIF87A_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61, 0x01, 0x00]);
const WEBP_VP8X_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x24, 0x00, 0x00, 0x00, // size
  0x57, 0x45, 0x42, 0x50, // WEBP
  0x56, 0x50, 0x38, 0x58, // VP8X
]);

function makeSizedJpeg(totalBytes: number): Uint8Array {
  const buf = new Uint8Array(totalBytes);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  return buf;
}

describe('media-validation magic-byte & anti-spoofing security checks', () => {
  it('detects valid JPEG, PNG, WebP, and GIF magic-byte headers', () => {
    expect(detectImageMimeFromMagicBytes(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectImageMimeFromMagicBytes(PNG_BYTES)).toBe('image/png');
    expect(detectImageMimeFromMagicBytes(WEBP_VP8X_BYTES)).toBe('image/webp');
    expect(detectImageMimeFromMagicBytes(GIF89A_BYTES)).toBe('image/gif');
    expect(detectImageMimeFromMagicBytes(GIF87A_BYTES)).toBe('image/gif');
  });

  it('rejects spoofed HTML, SVG, PE/ELF executables, PDF, and ZIP payloads renamed to .jpg', () => {
    const encoder = new TextEncoder();
    const spoofedPayloads: Array<{ label: string; bytes: Uint8Array }> = [
      { label: 'HTML script', bytes: encoder.encode('<!DOCTYPE html><script>alert(1)</script>') },
      { label: 'SVG XSS', bytes: encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
      { label: 'Windows PE exe', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]) },
      { label: 'Linux ELF binary', bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]) },
      { label: 'PDF document', bytes: encoder.encode('%PDF-1.7\n1 0 obj') },
      { label: 'ZIP archive', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]) },
      { label: 'RIFF AVI (non-WebP)', bytes: encoder.encode('RIFF\x24\x00\x00\x00AVI LIST') },
    ];

    for (const payload of spoofedPayloads) {
      expect(detectImageMimeFromMagicBytes(payload.bytes), payload.label).toBeNull();
      expect(() =>
        validateImageUpload({
          bytes: payload.bytes,
          purpose: 'POST_IMAGE',
          declaredMimeType: 'image/jpeg',
        }),
      ).toThrowError(AppError);

      try {
        validateImageUpload({
          bytes: payload.bytes,
          purpose: 'POST_IMAGE',
          declaredMimeType: 'image/jpeg',
        });
      } catch (error) {
        expect((error as AppError).statusCode, payload.label).toBe(415);
      }
    }
  });

  it('rejects declared MIME mismatches and GIF avatars while accepting valid uploads', () => {
    // Valid POST_IMAGE GIF
    expect(
      validateImageUpload({
        bytes: GIF89A_BYTES,
        purpose: 'POST_IMAGE',
        declaredMimeType: 'image/gif',
      }),
    ).toEqual({
      purpose: 'POST_IMAGE',
      mimeType: 'image/gif',
      byteSize: GIF89A_BYTES.byteLength,
    });

    // Valid AVATAR PNG with omitted/octet-stream declared MIME
    expect(
      validateImageUpload({
        bytes: PNG_BYTES,
        purpose: 'AVATAR',
        declaredMimeType: 'application/octet-stream',
      }),
    ).toEqual({
      purpose: 'AVATAR',
      mimeType: 'image/png',
      byteSize: PNG_BYTES.byteLength,
    });

    // GIF disallowed for AVATAR -> 415
    try {
      validateImageUpload({
        bytes: GIF89A_BYTES,
        purpose: 'AVATAR',
        declaredMimeType: 'image/gif',
      });
      expect.unreachable('Expected GIF avatar to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(415);
    }

    // PNG bytes claiming image/jpeg -> 415
    try {
      validateImageUpload({
        bytes: PNG_BYTES,
        purpose: 'POST_IMAGE',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected MIME mismatch to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).statusCode).toBe(415);
    }
  });

  it('enforces exact 4 MB post image and 2 MB avatar byte size caps and rejects empty/invalid purpose', () => {
    // Exact boundary passes
    expect(
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.POST_IMAGE_MAX_BYTES),
        purpose: 'POST_IMAGE',
        declaredMimeType: 'image/jpeg',
      }).byteSize,
    ).toBe(LIMITS.POST_IMAGE_MAX_BYTES);

    expect(
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.AVATAR_IMAGE_MAX_BYTES),
        purpose: 'AVATAR',
        declaredMimeType: 'image/jpeg',
      }).byteSize,
    ).toBe(LIMITS.AVATAR_IMAGE_MAX_BYTES);

    // 1 byte over POST_IMAGE cap -> 413
    try {
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.POST_IMAGE_MAX_BYTES + 1),
        purpose: 'POST_IMAGE',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected oversized post image to fail');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(413);
    }

    // 1 byte over AVATAR cap -> 413
    try {
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.AVATAR_IMAGE_MAX_BYTES + 1),
        purpose: 'AVATAR',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected oversized avatar to fail');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(413);
    }

    // Empty file -> 400
    try {
      validateImageUpload({
        bytes: new Uint8Array(0),
        purpose: 'POST_IMAGE',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected empty file to fail');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(400);
    }

    // Unknown purpose (e.g., COVER_PHOTO) -> 400
    try {
      validateImageUpload({
        bytes: JPEG_BYTES,
        purpose: 'COVER_PHOTO',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected unsupported purpose to fail');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(400);
    }
  });

  it('validates STORY_IMAGE uploads (<= 4 MB, JPEG/PNG/WebP only, rejects GIF and >4 MB)', () => {
    expect(
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.STORY_IMAGE_MAX_BYTES),
        purpose: 'STORY_IMAGE',
        declaredMimeType: 'image/jpeg',
      }),
    ).toEqual({
      purpose: 'STORY_IMAGE',
      mimeType: 'image/jpeg',
      byteSize: LIMITS.STORY_IMAGE_MAX_BYTES,
    });

    expect(
      validateImageUpload({
        bytes: WEBP_VP8X_BYTES,
        purpose: 'STORY_IMAGE',
        declaredMimeType: 'image/webp',
      }).mimeType,
    ).toBe('image/webp');

    // GIF disallowed for STORY_IMAGE -> 415
    try {
      validateImageUpload({
        bytes: GIF89A_BYTES,
        purpose: 'STORY_IMAGE',
        declaredMimeType: 'image/gif',
      });
      expect.unreachable('Expected GIF story image to be rejected');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(415);
    }

    // 1 byte over STORY_IMAGE cap -> 413
    try {
      validateImageUpload({
        bytes: makeSizedJpeg(LIMITS.STORY_IMAGE_MAX_BYTES + 1),
        purpose: 'STORY_IMAGE',
        declaredMimeType: 'image/jpeg',
      });
      expect.unreachable('Expected oversized story image to fail');
    } catch (error) {
      expect((error as AppError).statusCode).toBe(413);
    }
  });
});
