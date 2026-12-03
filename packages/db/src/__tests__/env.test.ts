import { describe, expect, it } from 'vitest';
import { parseDbEnv } from '../env.js';

describe('parseDbEnv', () => {
  it('parses DATABASE_URL and defaults DATABASE_DIRECT_URL when omitted', () => {
    const env = parseDbEnv({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/facebook_clone',
    });

    expect(env).toEqual({
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/facebook_clone',
      DATABASE_DIRECT_URL: 'postgresql://postgres:postgres@localhost:5432/facebook_clone',
    });
  });

  it('preserves explicit DATABASE_DIRECT_URL for Neon migrations', () => {
    const env = parseDbEnv({
      DATABASE_URL: 'postgresql://user:pass@ep-cool-pooler.us-east-2.aws.neon.tech/neondb',
      DATABASE_DIRECT_URL: 'postgresql://user:pass@ep-cool.us-east-2.aws.neon.tech/neondb',
    });

    expect(env.DATABASE_URL).toContain('pooler');
    expect(env.DATABASE_DIRECT_URL).not.toContain('pooler');
  });

  it('fails fast on missing DATABASE_URL', () => {
    expect(() => parseDbEnv({})).toThrowError(/\[@repo\/db\][\s\S]*DATABASE_URL/);
  });

  it('fails fast on non-postgres URLs without leaking embedded credentials', () => {
    const secretUrl = 'mysql://admin:super_secret_pw_999@db.internal:3306/app';
    let caught: unknown;
    try {
      parseDbEnv({ DATABASE_URL: secretUrl });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('DATABASE_URL');
    expect((caught as Error).message).not.toContain('super_secret_pw_999');
    expect((caught as Error).message).not.toContain(secretUrl);
  });
});
