export interface SecurityHeader {
  key: string;
  value: string;
}

export interface BuildSecurityHeadersOptions {
  isProd: boolean;
  realtimeUrl?: string;
}

function deriveRealtimeConnectOrigins(realtimeUrl?: string): string[] {
  if (!realtimeUrl) {
    return [];
  }

  try {
    const parsed = new URL(realtimeUrl.trim());
    const host = parsed.host;
    if (!host) {
      return [];
    }

    if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') {
      return [`https://${host}`, `wss://${host}`];
    }

    if (parsed.protocol === 'http:' || parsed.protocol === 'ws:') {
      return [`http://${host}`, `ws://${host}`];
    }

    return [];
  } catch {
    return [];
  }
}

/**
 * Builds enforcing baseline security HTTP headers and static Content-Security-Policy
 * for Next.js App Router responses (preserving static/ISR caching for public SEO pages).
 */
export function buildSecurityHeaders({
  isProd,
  realtimeUrl,
}: BuildSecurityHeadersOptions): SecurityHeader[] {
  const realtimeOrigins = deriveRealtimeConnectOrigins(realtimeUrl);
  const connectSources = Array.from(
    new Set([
      "'self'",
      ...realtimeOrigins,
      ...(isProd ? [] : ['ws://localhost:*', 'ws://127.0.0.1:*', 'wss://localhost:*']),
    ]),
  );

  const scriptSources = isProd
    ? ["'self'", "'unsafe-inline'"]
    : ["'self'", "'unsafe-inline'", "'unsafe-eval'"];

  const cspDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https://res.cloudinary.com https://lh3.googleusercontent.com",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${scriptSources.join(' ')}`,
    `connect-src ${connectSources.join(' ')}`,
    ...(isProd ? ['upgrade-insecure-requests'] : []),
  ];

  const headers: SecurityHeader[] = [
    {
      key: 'Content-Security-Policy',
      value: cspDirectives.join('; '),
    },
    {
      key: 'X-Frame-Options',
      value: 'DENY',
    },
    {
      key: 'X-Content-Type-Options',
      value: 'nosniff',
    },
    {
      key: 'Referrer-Policy',
      value: 'strict-origin-when-cross-origin',
    },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
    },
  ];

  if (isProd) {
    headers.push({
      key: 'Strict-Transport-Security',
      value: 'max-age=63072000; includeSubDomains; preload',
    });
  }

  return headers;
}
