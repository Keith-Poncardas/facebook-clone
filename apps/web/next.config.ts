import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { NextConfig } from 'next';
import { buildSecurityHeaders } from './src/lib/security-headers';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
// Load monorepo root .env without overriding already-defined environment variables (e.g., Vercel/CI)
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const nextConfig: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ['@repo/shared', '@repo/db'],
  serverExternalPackages: ['ioredis', 'pg'],
  experimental: {
    // Always fetch fresh RSC payloads for dynamic authenticated pages on client navigation.
    staleTimes: {
      dynamic: 0,
    },
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
    ],
  },
  async headers() {
    const securityHeaders = buildSecurityHeaders({
      isProd: process.env.NODE_ENV === 'production',
      realtimeUrl: process.env.NEXT_PUBLIC_REALTIME_URL,
    });

    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
