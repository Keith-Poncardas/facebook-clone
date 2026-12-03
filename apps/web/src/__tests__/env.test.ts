import { describe, expect, it } from 'vitest';
import { parseWebEnv, parseWebPublicEnv } from '@/lib/env';

describe('parseWebEnv', () => {
  it('parses valid foundational web environment variables', () => {
    const env = parseWebEnv({
      NODE_ENV: 'production',
      NEXT_PUBLIC_APP_URL: 'https://social.example.com',
      NEXT_PUBLIC_REALTIME_URL: 'https://rt.example.com',
    });

    expect(env).toEqual({
      NODE_ENV: 'production',
      NEXT_PUBLIC_APP_URL: 'https://social.example.com',
      NEXT_PUBLIC_REALTIME_URL: 'https://rt.example.com',
    });
  });

  it('accepts ws(s) URLs for NEXT_PUBLIC_REALTIME_URL', () => {
    const env = parseWebPublicEnv({
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      NEXT_PUBLIC_REALTIME_URL: 'wss://rt.example.com',
    });

    expect(env.NEXT_PUBLIC_REALTIME_URL).toBe('wss://rt.example.com');
  });

  it('fails fast with clear Zod error when required vars are missing', () => {
    expect(() => parseWebEnv({})).toThrowError(
      /\[@repo\/web\][\s\S]*NEXT_PUBLIC_APP_URL[\s\S]*NEXT_PUBLIC_REALTIME_URL/,
    );
  });

  it('fails fast on malformed URLs without leaking raw values', () => {
    const badValue = 'not-a-valid-secret-url';
    let caught: unknown;
    try {
      parseWebEnv({
        NEXT_PUBLIC_APP_URL: badValue,
        NEXT_PUBLIC_REALTIME_URL: 'http://localhost:4000',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('NEXT_PUBLIC_APP_URL');
    expect((caught as Error).message).not.toContain(badValue);
  });
});
