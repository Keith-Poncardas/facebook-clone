import { describe, expect, it } from 'vitest';
import { detectDbDriver } from '../client.js';

describe('detectDbDriver', () => {
  it('selects pg driver for local PostgreSQL and standard postgres URLs', () => {
    expect(detectDbDriver('postgresql://postgres:postgres@localhost:5432/facebook_clone')).toBe(
      'pg',
    );
    expect(detectDbDriver('postgres://user:pass@127.0.0.1:5432/app')).toBe('pg');
  });

  it('auto-detects neon driver for *.neon.tech hostnames', () => {
    expect(
      detectDbDriver(
        'postgresql://user:pass@ep-wispy-pond-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require',
      ),
    ).toBe('neon');
  });

  it('honors explicit driver override', () => {
    expect(detectDbDriver('postgresql://postgres:postgres@localhost:5432/db', 'neon')).toBe(
      'neon',
    );
    expect(detectDbDriver('postgresql://u:p@ep-test.neon.tech/neondb', 'pg')).toBe('pg');
  });
});
