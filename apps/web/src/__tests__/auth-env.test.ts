import { describe, expect, it } from 'vitest';
import { isGoogleOAuthConfigured, parseAuthEnv } from '@/lib/auth-env';

describe('@repo/web auth-env', () => {
  const validSecret = 'a'.repeat(32);

  it('parses valid auth env with NEXT_PUBLIC_APP_URL fallback and optional Google pair', () => {
    const parsed = parseAuthEnv({
      BETTER_AUTH_SECRET: validSecret,
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
    });

    expect(parsed.BETTER_AUTH_URL).toBe('http://localhost:3000');
    expect(parsed.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(isGoogleOAuthConfigured({})).toBe(false);

    const withGoogle = parseAuthEnv({
      BETTER_AUTH_SECRET: validSecret,
      BETTER_AUTH_URL: 'https://socialbook.app',
      GOOGLE_CLIENT_ID: 'gid-123',
      GOOGLE_CLIENT_SECRET: 'gsecret-456',
    });
    expect(withGoogle.GOOGLE_CLIENT_ID).toBe('gid-123');
    expect(
      isGoogleOAuthConfigured({
        GOOGLE_CLIENT_ID: 'gid-123',
        GOOGLE_CLIENT_SECRET: 'gsecret-456',
      }),
    ).toBe(true);
  });

  it('rejects short secrets without echoing secret values and enforces Google pair', () => {
    let secretErr: unknown;
    try {
      parseAuthEnv({
        BETTER_AUTH_SECRET: 'too_short_secret_value',
        BETTER_AUTH_URL: 'http://localhost:3000',
      });
    } catch (error) {
      secretErr = error;
    }
    expect(secretErr).toBeInstanceOf(Error);
    expect((secretErr as Error).message).toContain('BETTER_AUTH_SECRET');
    expect((secretErr as Error).message).not.toContain('too_short_secret_value');

    let partialGoogleErr: unknown;
    try {
      parseAuthEnv({
        BETTER_AUTH_SECRET: validSecret,
        BETTER_AUTH_URL: 'http://localhost:3000',
        GOOGLE_CLIENT_ID: 'only-id-no-secret',
      });
    } catch (error) {
      partialGoogleErr = error;
    }
    expect(partialGoogleErr).toBeInstanceOf(Error);
    expect((partialGoogleErr as Error).message).toContain('GOOGLE_CLIENT_SECRET');
  });
});
