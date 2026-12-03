import { USERNAME_REGEX } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { generateUniqueUsername, normalizeUsernameBase } from '@/lib/username';

describe('@repo/web username generator', () => {
  it('normalizes special characters, short names, email fallback, and max length', () => {
    expect(normalizeUsernameBase({ name: 'Jane O’Connor-Smith!' })).toBe('jane_o_connor_smith');
    expect(normalizeUsernameBase({ name: 'Li' })).toBe('user_li');
    expect(normalizeUsernameBase({ name: '   ', email: 'Alice.Dev+1@gmail.com' })).toBe(
      'alice_dev_1',
    );
    expect(normalizeUsernameBase({ name: '!!!' })).toBe('user');

    const longHandle = normalizeUsernameBase({ name: 'a'.repeat(50) });
    expect(longHandle.length).toBeLessThanOrEqual(30);
    expect(USERNAME_REGEX.test(longHandle)).toBe(true);
  });

  it('resolves username collisions with bounded valid URL-safe suffixes', async () => {
    const taken = new Set(['jane_doe', 'jane_doe_ab12']);
    let callCount = 0;
    const suffixes = ['ab12', 'cd34'];

    const generated = await generateUniqueUsername(
      { name: 'Jane Doe' },
      async (candidate) => taken.has(candidate),
      {
        randomSuffix: () => suffixes[callCount++] ?? 'ef56',
      },
    );

    expect(generated).toBe('jane_doe_cd34');
    expect(USERNAME_REGEX.test(generated)).toBe(true);
  });

  it('keeps colliding max-length usernames within 30 chars', async () => {
    const base = 'a'.repeat(30);
    const generated = await generateUniqueUsername(
      { name: base },
      async (candidate) => candidate === base,
      { randomSuffix: () => '9f8e7d' },
    );

    expect(generated.length).toBeLessThanOrEqual(30);
    expect(USERNAME_REGEX.test(generated)).toBe(true);
    expect(generated.endsWith('_9f8e7d')).toBe(true);
  });
});
