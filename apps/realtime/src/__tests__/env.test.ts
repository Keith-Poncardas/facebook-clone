import { describe, expect, it } from 'vitest';
import { parseRealtimeEnv } from '../env.js';

const VALID_BASE_ENV = {
  REALTIME_CORS_ORIGIN: 'http://localhost:3000',
  REALTIME_TOKEN_SECRET: 'super-secret-realtime-hmac-key-at-least-32-chars!',
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/facebook_clone',
};

describe('parseRealtimeEnv', () => {
  it('parses valid realtime environment variables with default port and normalized origins', () => {
    const env = parseRealtimeEnv(VALID_BASE_ENV);

    expect(env).toEqual({
      NODE_ENV: 'development',
      REALTIME_PORT: 4000,
      REALTIME_CORS_ORIGIN: 'http://localhost:3000',
      REALTIME_CORS_ORIGINS: ['http://localhost:3000'],
      REALTIME_TOKEN_SECRET: VALID_BASE_ENV.REALTIME_TOKEN_SECRET,
      REDIS_URL: VALID_BASE_ENV.REDIS_URL,
      DATABASE_URL: VALID_BASE_ENV.DATABASE_URL,
    });
  });

  it('parses explicit port, production NODE_ENV, and multiple comma-separated origins', () => {
    const env = parseRealtimeEnv({
      ...VALID_BASE_ENV,
      NODE_ENV: 'production',
      REALTIME_PORT: '8080',
      REALTIME_CORS_ORIGIN: 'https://social.example.com/, https://www.social.example.com ',
      REDIS_URL: 'rediss://default:secret@redis.example.com:6380',
    });

    expect(env.NODE_ENV).toBe('production');
    expect(env.REALTIME_PORT).toBe(8080);
    expect(env.REALTIME_CORS_ORIGINS).toEqual([
      'https://social.example.com',
      'https://www.social.example.com',
    ]);
  });

  it('fails fast when required variables are missing', () => {
    expect(() => parseRealtimeEnv({})).toThrowError(/REALTIME_CORS_ORIGIN/);
    expect(() => parseRealtimeEnv({})).toThrowError(/REALTIME_TOKEN_SECRET/);
    expect(() => parseRealtimeEnv({})).toThrowError(/REDIS_URL/);
    expect(() => parseRealtimeEnv({})).toThrowError(/DATABASE_URL/);
  });

  it('rejects wildcard CORS origin and malformed URLs without leaking raw values', () => {
    expect(() =>
      parseRealtimeEnv({
        ...VALID_BASE_ENV,
        REALTIME_CORS_ORIGIN: '*',
      }),
    ).toThrowError(/REALTIME_CORS_ORIGIN/);

    const malformed = 'ftp://secret-internal-host.local';
    let caught: unknown;
    try {
      parseRealtimeEnv({
        ...VALID_BASE_ENV,
        REALTIME_CORS_ORIGIN: malformed,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('REALTIME_CORS_ORIGIN');
    expect((caught as Error).message).not.toContain(malformed);
  });

  it('rejects weak REALTIME_TOKEN_SECRET without leaking its value', () => {
    const weakSecret = 'my-weak-secret-never-echo';
    let caught: unknown;
    try {
      parseRealtimeEnv({
        ...VALID_BASE_ENV,
        REALTIME_TOKEN_SECRET: weakSecret,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('REALTIME_TOKEN_SECRET');
    expect((caught as Error).message).not.toContain(weakSecret);
  });

  it('falls back to PaaS PORT when REALTIME_PORT is unset and prioritizes REALTIME_PORT when both are set', () => {
    const withPaaSPort = parseRealtimeEnv({
      ...VALID_BASE_ENV,
      PORT: '9090',
    });
    expect(withPaaSPort.REALTIME_PORT).toBe(9090);

    const withBoth = parseRealtimeEnv({
      ...VALID_BASE_ENV,
      PORT: '9090',
      REALTIME_PORT: '4500',
    });
    expect(withBoth.REALTIME_PORT).toBe(4500);
  });

  it.each(['0', '70000', 'abc', '-5'])('rejects invalid REALTIME_PORT=%s', (badPort) => {
    expect(() =>
      parseRealtimeEnv({
        ...VALID_BASE_ENV,
        REALTIME_PORT: badPort,
      }),
    ).toThrowError(/REALTIME_PORT/);
  });
});
