import { randomBytes } from 'node:crypto';

let lastTimestampMs = 0;
let sameMsSequence = 0;

/**
 * Generates an RFC 9562 monotonic UUIDv7 string (48-bit Unix ms timestamp,
 * version 7, 12-bit monotonic same-millisecond sequence, RFC variant 0b10,
 * and 62 bits of cryptographic randomness).
 */
export function generateUuidV7(): string {
  let nowMs = Date.now();
  const bytes = randomBytes(16);

  if (nowMs > lastTimestampMs) {
    lastTimestampMs = nowMs;
    // Initialize 12-bit sub-ms counter from random bytes (leave headroom for bursts)
    sameMsSequence = (((bytes[6] ?? 0) & 0x07) << 8) | (bytes[7] ?? 0);
  } else {
    sameMsSequence += 1;
    if (sameMsSequence > 0x0fff) {
      lastTimestampMs += 1;
      sameMsSequence = 0;
    }
    nowMs = lastTimestampMs;
  }

  // 48-bit big-endian timestamp in bytes[0..5]
  const tsHigh = Math.floor(nowMs / 0x1_0000_0000);
  const tsLow = nowMs >>> 0;
  bytes[0] = (tsHigh >>> 8) & 0xff;
  bytes[1] = tsHigh & 0xff;
  bytes[2] = (tsLow >>> 24) & 0xff;
  bytes[3] = (tsLow >>> 16) & 0xff;
  bytes[4] = (tsLow >>> 8) & 0xff;
  bytes[5] = tsLow & 0xff;

  // Version 7 (0111) + 12-bit monotonic sequence in bytes[6..7]
  bytes[6] = 0x70 | ((sameMsSequence >>> 8) & 0x0f);
  bytes[7] = sameMsSequence & 0xff;

  // RFC 9562 variant (10xx) in byte[8]
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
