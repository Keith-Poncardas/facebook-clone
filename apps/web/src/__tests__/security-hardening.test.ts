import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, sanitizeError } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { buildSecurityHeaders } from '@/lib/security-headers';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(currentDir, '..');
const webRootDir = path.resolve(webSrcDir, '..');
const repoRootDir = path.resolve(webRootDir, '../..');

const SERVER_ONLY_SECRETS = [
  'CLOUDINARY_API_SECRET',
  'CLOUDINARY_API_KEY',
  'BETTER_AUTH_SECRET',
  'REALTIME_TOKEN_SECRET',
  'DATABASE_URL',
  'DATABASE_DIRECT_URL',
  'REDIS_URL',
  'GOOGLE_CLIENT_SECRET',
] as const;

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') {
        continue;
      }
      results.push(...collectSourceFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('P6-S2 Security Hardening & Static Secret Isolation Audit', () => {
  it('enforces strict production security headers, CSP, and HSTS while disabling poweredByHeader', () => {
    const nextConfigText = fs.readFileSync(path.join(webRootDir, 'next.config.ts'), 'utf8');
    expect(nextConfigText).toMatch(/poweredByHeader:\s*false/);

    const prodHeaders = buildSecurityHeaders({
      isProd: true,
      realtimeUrl: 'https://realtime.socialbook.example.com',
    });
    const headerMap = new Map(prodHeaders.map((h) => [h.key.toLowerCase(), h.value]));

    const csp = headerMap.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).toContain('https://realtime.socialbook.example.com');
    expect(csp).toContain('wss://realtime.socialbook.example.com');
    expect(csp).not.toContain("'unsafe-eval'");

    expect(headerMap.get('strict-transport-security')).toBe(
      'max-age=63072000; includeSubDomains; preload',
    );
    expect(headerMap.get('x-frame-options')).toBe('DENY');
    expect(headerMap.get('x-content-type-options')).toBe('nosniff');
    expect(headerMap.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headerMap.get('permissions-policy')).toContain('camera=()');

    const devHeaders = buildSecurityHeaders({ isProd: false });
    const devMap = new Map(devHeaders.map((h) => [h.key.toLowerCase(), h.value]));
    expect(devMap.has('strict-transport-security')).toBe(false);
    expect(devMap.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
  });

  it('sanitizes unexpected internal errors without leaking stack traces, SQL, or connection URLs', () => {
    const rawError = new Error(
      'FATAL: password authentication failed for postgresql://admin:supersecret@db.internal:5432/prod',
    );
    const sanitized = sanitizeError(rawError);

    expect(sanitized.statusCode).toBe(500);
    expect(sanitized.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(sanitized)).not.toContain('supersecret');
    expect(JSON.stringify(sanitized)).not.toContain('postgresql://');
    expect(JSON.stringify(sanitized)).not.toContain('password authentication');

    const appErr = AppError.forbidden('You cannot modify another user post.');
    const sanitizedAppErr = sanitizeError(appErr);
    expect(sanitizedAppErr.statusCode).toBe(403);
    expect(sanitizedAppErr.body.error.code).toBe('FORBIDDEN');
    expect(sanitizedAppErr.body.error.message).toBe('You cannot modify another user post.');
  });

  it('ensures zero server-only secrets or server-only workspace packages appear in "use client" modules', () => {
    const allFiles = collectSourceFiles(webSrcDir);
    const clientFiles = allFiles.filter((filePath) => {
      const content = fs.readFileSync(filePath, 'utf8').trimStart();
      return content.startsWith("'use client'") || content.startsWith('"use client"');
    });

    expect(clientFiles.length).toBeGreaterThan(0);

    for (const filePath of clientFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const relative = path.relative(webRootDir, filePath);

      for (const secretKey of SERVER_ONLY_SECRETS) {
        expect(content, `${relative} must never reference ${secretKey}`).not.toContain(secretKey);
      }

      expect(content, `${relative} must never import @repo/shared/server`).not.toContain(
        '@repo/shared/server',
      );
      expect(content, `${relative} must never import @repo/db`).not.toMatch(
        /from\s+['"]@repo\/db['"]/,
      );
    }
  });

  it('provides a hardened non-root multi-stage Dockerfile and .dockerignore for apps/realtime', () => {
    const dockerfile = fs.readFileSync(path.join(repoRootDir, 'apps/realtime/Dockerfile'), 'utf8');
    expect(dockerfile).toContain('FROM node:22-alpine');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('HEALTHCHECK');
    expect(dockerfile).toContain('/health');
    expect(dockerfile).toContain('NODE_ENV=production');

    const dockerignore = fs.readFileSync(path.join(repoRootDir, '.dockerignore'), 'utf8');
    expect(dockerignore).toContain('.env');
    expect(dockerignore).toContain('node_modules');
  });
});
