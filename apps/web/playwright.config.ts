import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(currentDir, '../../.env') });

const PORT = Number(process.env.PLAYWRIGHT_PORT || 3100);
const REALTIME_PORT = Number(process.env.PLAYWRIGHT_REALTIME_PORT || 4000);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const REALTIME_URL = `http://127.0.0.1:${REALTIME_PORT}`;
const SHARED_REALTIME_SECRET =
  process.env.REALTIME_TOKEN_SECRET || 'playwright-local-realtime-token-secret-32-chars-min';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'desktop-chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-chromium',
      use: { ...devices['Pixel 5'] },
    },
  ],
  webServer: [
    {
      command: 'pnpm --filter @repo/realtime start',
      cwd: path.resolve(currentDir, '../..'),
      url: `${REALTIME_URL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'production',
        REALTIME_PORT: String(REALTIME_PORT),
        REALTIME_CORS_ORIGIN: `${BASE_URL},http://localhost:${PORT}`,
        REALTIME_TOKEN_SECRET: SHARED_REALTIME_SECRET,
        ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
        ...(process.env.REDIS_URL ? { REDIS_URL: process.env.REDIS_URL } : {}),
      },
    },
    {
      command: `pnpm exec next start -H 127.0.0.1 -p ${PORT}`,
      url: `${BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'production',
        NEXT_PUBLIC_APP_URL: BASE_URL,
        NEXT_PUBLIC_REALTIME_URL: REALTIME_URL,
        BETTER_AUTH_URL: BASE_URL,
        REALTIME_TOKEN_SECRET: SHARED_REALTIME_SECRET,
        ...(process.env.BETTER_AUTH_SECRET
          ? { BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET }
          : {}),
        ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
        ...(process.env.REDIS_URL ? { REDIS_URL: process.env.REDIS_URL } : {}),
        ...(process.env.GOOGLE_CLIENT_ID
          ? { GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID }
          : {}),
        ...(process.env.GOOGLE_CLIENT_SECRET
          ? { GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET }
          : {}),
      },
    },
  ],
});
