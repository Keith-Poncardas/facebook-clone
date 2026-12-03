import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../constants.js';
import {
  parseRealtimeTokenEnv,
  REALTIME_TOKEN_AUDIENCE,
  REALTIME_TOKEN_ISSUER,
  signRealtimeToken,
  verifyRealtimeToken,
} from '../server/realtime-token.js';

const SECRET = 'super-secret-realtime-hmac-key-at-least-32-chars!';
const OTHER_SECRET = 'another-different-hmac-key-at-least-32-characters!';
const USER_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a1';
const SESSION_ID = '01937f5e-8a2b-7c3d-9e4f-1234567890a2';

function makeRawToken(header: object, payload: object, secret: string): string {
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`${h}.${p}`, 'utf8').digest('base64url');
  return `${h}.${p}.${sig}`;
}

describe('realtime-token (HS256 stateless WebSocket auth)', () => {
  it('signs and verifies a 60-second token with canonical claims', () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    const signed = signRealtimeToken({ userId: USER_ID, sessionId: SESSION_ID }, SECRET, {
      nowMs,
    });

    expect(signed.ttlSeconds).toBe(LIMITS.REALTIME_TOKEN_TTL_SECONDS);
    expect(signed.expiresAt).toBe('2026-12-02T10:01:00.000Z');
    expect(signed.token.split('.')).toHaveLength(3);

    const verified = verifyRealtimeToken(signed.token, SECRET, { nowMs: nowMs + 59_000 });
    expect(verified).toEqual({
      valid: true,
      claims: {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: REALTIME_TOKEN_ISSUER,
        aud: REALTIME_TOKEN_AUDIENCE,
        iat: Math.floor(nowMs / 1000),
        exp: Math.floor(nowMs / 1000) + 60,
      },
    });
  });

  it('rejects expired tokens at and past exp', () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    const signed = signRealtimeToken({ userId: USER_ID, sessionId: SESSION_ID }, SECRET, {
      nowMs,
    });

    expect(verifyRealtimeToken(signed.token, SECRET, { nowMs: nowMs + 60_000 })).toEqual({
      valid: false,
      reason: 'expired',
    });
    expect(verifyRealtimeToken(signed.token, SECRET, { nowMs: nowMs + 120_000 })).toEqual({
      valid: false,
      reason: 'expired',
    });
  });

  it('rejects tokens signed with a different secret or tampered payloads', () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    const signed = signRealtimeToken({ userId: USER_ID, sessionId: SESSION_ID }, SECRET, {
      nowMs,
    });

    expect(verifyRealtimeToken(signed.token, OTHER_SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'invalid_signature',
    });

    const [header, _payload, sig] = signed.token.split('.') as [string, string, string];
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        sub: '01937f5e-8a2b-7c3d-9e4f-999999999999',
        sid: SESSION_ID,
        iss: REALTIME_TOKEN_ISSUER,
        aud: REALTIME_TOKEN_AUDIENCE,
        iat: Math.floor(nowMs / 1000),
        exp: Math.floor(nowMs / 1000) + 60,
      }),
      'utf8',
    ).toString('base64url');

    expect(verifyRealtimeToken(`${header}.${tamperedPayload}.${sig}`, SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'invalid_signature',
    });
  });

  it('rejects alg:none, malformed strings, oversized tokens, and over-TTL forged tokens', () => {
    const nowMs = Date.UTC(2026, 11, 2, 10, 0, 0);
    const nowSec = Math.floor(nowMs / 1000);

    expect(verifyRealtimeToken(undefined, SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(verifyRealtimeToken('', SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(verifyRealtimeToken('not.a.valid.token.format', SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(verifyRealtimeToken('a'.repeat(1_500), SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'malformed',
    });

    const algNoneToken = makeRawToken(
      { alg: 'none', typ: 'JWT' },
      {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: REALTIME_TOKEN_ISSUER,
        aud: REALTIME_TOKEN_AUDIENCE,
        iat: nowSec,
        exp: nowSec + 60,
      },
      SECRET,
    );
    expect(verifyRealtimeToken(algNoneToken, SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'malformed',
    });

    // Forged long-lived token (even signed with secret) is rejected by max-TTL guard
    const overTtlToken = makeRawToken(
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: REALTIME_TOKEN_ISSUER,
        aud: REALTIME_TOKEN_AUDIENCE,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      SECRET,
    );
    expect(verifyRealtimeToken(overTtlToken, SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'invalid_claims',
    });

    // Future-dated token beyond skew is rejected
    const futureToken = makeRawToken(
      { alg: 'HS256', typ: 'JWT' },
      {
        sub: USER_ID,
        sid: SESSION_ID,
        iss: REALTIME_TOKEN_ISSUER,
        aud: REALTIME_TOKEN_AUDIENCE,
        iat: nowSec + 30,
        exp: nowSec + 90,
      },
      SECRET,
    );
    expect(verifyRealtimeToken(futureToken, SECRET, { nowMs })).toEqual({
      valid: false,
      reason: 'invalid_claims',
    });
  });

  it('rejects weak secrets and out-of-range TTLs at sign time', () => {
    expect(() =>
      signRealtimeToken({ userId: USER_ID, sessionId: SESSION_ID }, 'too-short'),
    ).toThrow(/at least 32/);

    expect(() =>
      signRealtimeToken({ userId: USER_ID, sessionId: SESSION_ID }, SECRET, { ttlSeconds: 61 }),
    ).toThrow(/between 1 and 60/);
  });

  it('validates REALTIME_TOKEN_SECRET via parseRealtimeTokenEnv without leaking values', () => {
    expect(parseRealtimeTokenEnv({ REALTIME_TOKEN_SECRET: SECRET })).toEqual({
      REALTIME_TOKEN_SECRET: SECRET,
    });

    const weakSecret = 'short-secret-never-echo';
    let caught: unknown;
    try {
      parseRealtimeTokenEnv({ REALTIME_TOKEN_SECRET: weakSecret });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('REALTIME_TOKEN_SECRET');
    expect((caught as Error).message).not.toContain(weakSecret);
  });
});
