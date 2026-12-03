import { describe, expect, it } from 'vitest';
import { buildSecurityHeaders } from '@/lib/security-headers';

function toHeaderMap(headers: ReturnType<typeof buildSecurityHeaders>): Record<string, string> {
  return Object.fromEntries(headers.map((h) => [h.key, h.value]));
}

describe('buildSecurityHeaders', () => {
  it('returns enforcing production security headers including HSTS and no unsafe-eval', () => {
    const headers = toHeaderMap(
      buildSecurityHeaders({
        isProd: true,
        realtimeUrl: 'https://realtime.example.com/socket.io',
      }),
    );

    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Permissions-Policy']).toContain('camera=()');
    expect(headers['Strict-Transport-Security']).toBe(
      'max-age=63072000; includeSubDomains; preload',
    );

    const csp = headers['Content-Security-Policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('https://res.cloudinary.com');
    expect(csp).toContain('https://lh3.googleusercontent.com');
    expect(csp).toContain('https://realtime.example.com');
    expect(csp).toContain('wss://realtime.example.com');
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it('omits HSTS and upgrade-insecure-requests in development and derives http/ws realtime origins', () => {
    const headers = toHeaderMap(
      buildSecurityHeaders({
        isProd: false,
        realtimeUrl: 'ws://localhost:4000',
      }),
    );

    expect(headers['Strict-Transport-Security']).toBeUndefined();

    const csp = headers['Content-Security-Policy'] ?? '';
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain('http://localhost:4000');
    expect(csp).toContain('ws://localhost:4000');
    expect(csp).not.toContain('upgrade-insecure-requests');
  });

  it('handles missing or malformed realtimeUrl safely without throwing', () => {
    expect(() =>
      buildSecurityHeaders({ isProd: true, realtimeUrl: 'not-a-url' }),
    ).not.toThrow();

    const headers = toHeaderMap(buildSecurityHeaders({ isProd: true }));
    expect(headers['Content-Security-Policy']).toContain("connect-src 'self'");
  });
});
