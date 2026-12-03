import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(currentDir, './src') },
      {
        find: '@repo/shared/server',
        replacement: path.resolve(currentDir, '../../packages/shared/src/server/index.ts'),
      },
      {
        find: '@repo/shared',
        replacement: path.resolve(currentDir, '../../packages/shared/src/index.ts'),
      },
      {
        find: '@repo/db',
        replacement: path.resolve(currentDir, '../../packages/db/src/index.ts'),
      },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['src/**/*.integration.test.{ts,tsx}'],
  },
});
