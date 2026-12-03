import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '@repo/shared/server';
import { createBetterAuthRedisStorage } from '@/lib/auth-storage';

describe('@repo/web Better Auth Redis secondaryStorage', () => {
  it('stores, reads, and deletes session entries under ba:session:<key> with TTL', async () => {
    const store = new Map<string, { value: string; ttl?: number }>();
    const mockRedis = {
      async get(key: string) {
        return store.get(key)?.value ?? null;
      },
      async set(key: string, value: string, ...args: Array<string | number>) {
        const ttl = args[0] === 'EX' ? Number(args[1]) : undefined;
        store.set(key, { value, ttl });
        return 'OK';
      },
      async del(key: string) {
        return store.delete(key) ? 1 : 0;
      },
    };

    const storage = createBetterAuthRedisStorage(mockRedis);
    await storage.set('tok_abc', '{"session":"data"}', 3600);

    expect(store.has('ba:session:tok_abc')).toBe(true);
    expect(store.get('ba:session:tok_abc')?.ttl).toBe(3600);
    expect(await storage.get('tok_abc')).toBe('{"session":"data"}');

    await storage.delete('tok_abc');
    expect(await storage.get('tok_abc')).toBeNull();
  });

  it('falls back gracefully to null and logs warning if Redis throws on get', async () => {
    const warnings: string[] = [];
    const logger = createLogger('test-auth-cache', {
      minLevel: 'warn',
      write: (line) => warnings.push(line),
    });

    const failingRedis = {
      get: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
    };

    const storage = createBetterAuthRedisStorage(failingRedis, { logger });
    expect(await storage.get('tok_abc')).toBeNull();
    expect(warnings).toHaveLength(1);
  });
});
