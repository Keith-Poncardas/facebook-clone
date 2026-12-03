import { describe, expect, it } from 'vitest';
import { createLogger, redactSensitiveData, redactUrlCredentials } from '../server/logger.js';

describe('@repo/shared/server structured logger', () => {
  it('scrubs credentials embedded in database and Redis URLs', () => {
    expect(redactUrlCredentials('redis://default:s3cr3t@redis.example.com:6379')).toBe(
      'redis://***@redis.example.com:6379',
    );
    expect(redactUrlCredentials('rediss://:onlypass@upstash.io:6379/0')).toBe(
      'rediss://***@upstash.io:6379/0',
    );
    expect(redactUrlCredentials('postgresql://postgres:iamwebdev@localhost:5432/db')).toBe(
      'postgresql://***@localhost:5432/db',
    );
  });

  it('recursively redacts sensitive keys and handles circular objects', () => {
    const payload: Record<string, unknown> = {
      userId: 'u_123',
      password: 'my-plain-password',
      nested: {
        authorization: 'Bearer abc.def.ghi',
        sessionToken: 'sess_secret_value',
        cookie: 'better-auth.session_token=xyz',
        apiKey: 'cld_key_999',
        endpoint: 'rediss://default:topsecret@cache.prod:6379',
      },
      items: [{ clientSecret: 'oauth-secret', safe: 'ok' }],
    };
    payload.self = payload;

    const redacted = redactSensitiveData(payload) as Record<string, unknown>;
    const json = JSON.stringify(redacted);

    expect(redacted.userId).toBe('u_123');
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.self).toBe('[Circular]');
    expect(json).not.toContain('my-plain-password');
    expect(json).not.toContain('Bearer abc.def.ghi');
    expect(json).not.toContain('sess_secret_value');
    expect(json).not.toContain('better-auth.session_token');
    expect(json).not.toContain('cld_key_999');
    expect(json).not.toContain('topsecret');
    expect(json).not.toContain('oauth-secret');
    expect(json).toContain('rediss://***@cache.prod:6379');
  });

  it('emits JSON lines respecting minLevel and redacting error messages', () => {
    const lines: string[] = [];
    const logger = createLogger('test-service', {
      minLevel: 'info',
      includeStack: false,
      write: (line) => lines.push(line),
    });

    logger.debug('should be suppressed');
    logger.error('Failed connecting to rediss://default:pw@host:6379', {
      token: 'secret-token-value',
      error: new Error('ECONNREFUSED rediss://default:pw@host:6379'),
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(parsed.service).toBe('test-service');
    expect(parsed.level).toBe('error');
    expect(parsed.message).toBe('Failed connecting to rediss://***@host:6379');
    expect(lines[0]).not.toContain(':pw@');
    expect(lines[0]).not.toContain('secret-token-value');
  });
});
