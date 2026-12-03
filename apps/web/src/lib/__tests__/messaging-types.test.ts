import { describe, expect, it } from 'vitest';
import {
  buildDirectPairKey,
  decodeConversationCursor,
  decodeMessageCursor,
  DELETED_USER_DISPLAY_NAME,
  encodeConversationCursor,
  encodeMessageCursor,
  formatConversationDisplayName,
} from '../messaging-types';

const UUID_A = '019501a0-0000-7000-8000-000000000001';
const UUID_B = '019501a0-0000-7000-8000-000000000002';

describe('messaging-types helpers', () => {
  it('builds a symmetric canonical direct pair key regardless of argument order', () => {
    expect(buildDirectPairKey(UUID_A, UUID_B)).toBe(`${UUID_A}:${UUID_B}`);
    expect(buildDirectPairKey(UUID_B, UUID_A)).toBe(`${UUID_A}:${UUID_B}`);
  });

  it('formats conversation display names for GROUP, DIRECT, and deleted-partner DIRECT', () => {
    expect(
      formatConversationDisplayName({
        type: 'GROUP',
        name: 'Weekend Hiking',
        otherUser: null,
      }),
    ).toBe('Weekend Hiking');

    expect(
      formatConversationDisplayName({
        type: 'DIRECT',
        name: null,
        otherUser: { name: 'Ada Lovelace' },
      }),
    ).toBe('Ada Lovelace');

    expect(
      formatConversationDisplayName({
        type: 'DIRECT',
        name: null,
        otherUser: null,
      }),
    ).toBe(DELETED_USER_DISPLAY_NAME);
  });

  it('round-trips valid conversation cursors and rejects malformed cursors', () => {
    const encoded = encodeConversationCursor({
      sortAt: '2026-12-02T10:00:00.000Z',
      id: UUID_A,
    });
    expect(decodeConversationCursor(encoded)).toEqual({
      sortAt: '2026-12-02T10:00:00.000Z',
      id: UUID_A,
    });

    expect(decodeConversationCursor('not-valid-base64!!!')).toBeNull();
    expect(
      decodeConversationCursor(
        Buffer.from(JSON.stringify({ s: 'not-a-date', i: UUID_A })).toString('base64url'),
      ),
    ).toBeNull();
    expect(
      decodeConversationCursor(
        Buffer.from(JSON.stringify({ s: '2026-12-02T10:00:00.000Z', i: 'bad-uuid' })).toString(
          'base64url',
        ),
      ),
    ).toBeNull();
  });

  it('round-trips valid message cursors and rejects malformed cursors', () => {
    const encoded = encodeMessageCursor({
      createdAt: '2026-12-02T10:05:30.123Z',
      id: UUID_B,
    });
    expect(decodeMessageCursor(encoded)).toEqual({
      createdAt: '2026-12-02T10:05:30.123Z',
      id: UUID_B,
    });

    expect(decodeMessageCursor('')).toBeNull();
    expect(
      decodeMessageCursor(
        Buffer.from(JSON.stringify({ c: '2026-12-02T10:05:30.123Z', i: '123' })).toString(
          'base64url',
        ),
      ),
    ).toBeNull();
  });
});
