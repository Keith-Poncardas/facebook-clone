import { describe, expect, it } from 'vitest';
import { generateUuidV7 } from '../uuid.js';

const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('generateUuidV7', () => {
  it('generates RFC 9562 valid UUIDv7 strings with accurate embedded timestamp', () => {
    const beforeMs = Date.now();
    const id = generateUuidV7();
    const afterMs = Date.now();

    expect(id).toMatch(UUID_V7_REGEX);

    const tsHex = id.replaceAll('-', '').slice(0, 12);
    const decodedMs = Number.parseInt(tsHex, 16);
    expect(decodedMs).toBeGreaterThanOrEqual(beforeMs);
    expect(decodedMs).toBeLessThanOrEqual(afterMs + 5);
  });

  it('produces strictly monotonically ascending and unique IDs across rapid same-ms calls', () => {
    const count = 2000;
    const ids = Array.from({ length: count }, () => generateUuidV7());

    expect(new Set(ids).size).toBe(count);

    for (let i = 1; i < ids.length; i += 1) {
      const prev = ids[i - 1]!;
      const curr = ids[i]!;
      expect(curr > prev).toBe(true);
    }
  });
});
