import { describe, expect, it } from 'vitest';
import { AppError } from '@repo/shared';
import { assertSameOrigin, getClientIp, validateRequestOrigin } from '../lib/csrf';

function makeRequest(method: string, headers: Record<string, string> = {}): Request {
  return new Request('https://socialbook.app/api/posts', {
    method,
    headers,
  });
}

describe('@repo/web CSRF origin validation & IP extraction', () => {
  const allowed = ['https://socialbook.app'];

  it('allows safe HTTP methods without Origin or Referer headers', () => {
    expect(validateRequestOrigin(makeRequest('GET'), allowed)).toEqual({ ok: true });
    expect(validateRequestOrigin(makeRequest('HEAD'), allowed)).toEqual({ ok: true });
    expect(validateRequestOrigin(makeRequest('OPTIONS'), allowed)).toEqual({ ok: true });
  });

  it('allows state-changing requests with an exact matching Origin or Referer fallback', () => {
    expect(
      validateRequestOrigin(makeRequest('POST', { origin: 'https://socialbook.app' }), allowed),
    ).toEqual({ ok: true });

    expect(
      validateRequestOrigin(
        makeRequest('DELETE', { referer: 'https://socialbook.app/posts/123?tab=comments' }),
        allowed,
      ),
    ).toEqual({ ok: true });
  });

  it('rejects cross-origin, prefix-spoofed, null, malformed, and missing origins', () => {
    expect(
      validateRequestOrigin(makeRequest('POST', { origin: 'https://evil.example' }), allowed).ok,
    ).toBe(false);

    // Prefix spoofing attack must fail exact URL.origin comparison
    expect(
      validateRequestOrigin(
        makeRequest('POST', { origin: 'https://socialbook.app.evil.com' }),
        allowed,
      ).ok,
    ).toBe(false);

    expect(
      validateRequestOrigin(makeRequest('PATCH', { origin: 'null' }), allowed).ok,
    ).toBe(false);

    expect(
      validateRequestOrigin(makeRequest('POST', { origin: 'not-a-valid-url' }), allowed).ok,
    ).toBe(false);

    expect(validateRequestOrigin(makeRequest('POST'), allowed)).toEqual({
      ok: false,
      reason: 'missing_origin',
    });

    // Invalid Origin must NOT fall back to a valid Referer
    expect(
      validateRequestOrigin(
        makeRequest('POST', {
          origin: 'https://evil.example',
          referer: 'https://socialbook.app/feed',
        }),
        allowed,
      ),
    ).toEqual({ ok: false, reason: 'invalid_origin' });
  });

  it('throws 403 AppError from assertSameOrigin on invalid requests', () => {
    let caught: unknown;
    try {
      assertSameOrigin(makeRequest('POST', { origin: 'https://evil.example' }), allowed);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(403);
    expect((caught as AppError).code).toBe('FORBIDDEN');
  });

  it('extracts client IP safely from proxy headers with unknown fallback', () => {
    expect(
      getClientIp(makeRequest('POST', { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' })),
    ).toBe('203.0.113.5');
    expect(getClientIp(makeRequest('POST', { 'x-real-ip': '2001:db8::1' }))).toBe('2001:db8::1');
    expect(
      getClientIp(makeRequest('POST', { 'x-forwarded-for': 'invalid ip; DROP TABLE users' })),
    ).toBe('unknown');
    expect(getClientIp(makeRequest('POST'))).toBe('unknown');
  });
});
