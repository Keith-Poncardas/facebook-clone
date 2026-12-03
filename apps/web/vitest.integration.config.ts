import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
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
    environment: 'node',
    include: ['src/**/*.integration.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
