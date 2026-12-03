import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { formatZodEnvError } from '../env.js';

describe('formatZodEnvError', () => {
  it('lists offending variable names and reasons without leaking raw values', () => {
    const schema = z.object({
      SECRET_TOKEN: z.string().min(32, 'Must be at least 32 characters'),
      APP_URL: z.string().startsWith('https://', 'Must start with https://'),
    });

    const sensitiveInput = 'top-secret-short-val';
    const result = schema.safeParse({
      SECRET_TOKEN: sensitiveInput,
      APP_URL: 'http://insecure.local',
    });

    expect(result.success).toBe(false);
    if (result.success) return;

    const message = formatZodEnvError('@repo/test', result.error);
    expect(message).toContain('[@repo/test]');
    expect(message).toContain('SECRET_TOKEN');
    expect(message).toContain('APP_URL');
    expect(message).not.toContain(sensitiveInput);
    expect(message).not.toContain('http://insecure.local');
  });
});
