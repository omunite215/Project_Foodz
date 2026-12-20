import path from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

// Production and CI run in UTC; a machine in another zone would hide code that reads the
// process's zone instead of the store's. Set before the workers start, so they inherit it, and
// again in each project's `env`, which reaches the workers on every Vitest version.
process.env.TZ = 'UTC';

const resolve = {
  alias: {
    '@': root,
    // `server-only` throws outside React Server Components; tests run server code directly.
    'server-only': path.join(root, 'tests/support/server-only.ts'),
  },
};

export default defineConfig({
  resolve,
  test: {
    coverage: {
      provider: 'v8',
      include: ['server/**/*.ts', 'lib/**/*.ts'],
      exclude: ['server/db/generated/**', '**/*.test.ts'],
      reporter: ['text-summary', 'html', 'json-summary'],
    },
    projects: [
      {
        resolve,
        test: {
          name: 'unit',
          env: { TZ: 'UTC' },
          environment: 'node',
          include: ['server/**/*.test.ts', 'lib/**/*.test.ts', 'tests/unit/**/*.test.ts'],
        },
      },
      {
        resolve,
        test: {
          name: 'integration',
          env: { TZ: 'UTC' },
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/integration/global-setup.ts'],
          setupFiles: ['tests/integration/setup-env.ts'],
          // Better Auth loads `next/headers.js` itself to set cookies from Server Actions; running
          // it through Vite lets the tests' stand-in for the browser receive those cookies.
          server: { deps: { inline: ['better-auth'] } },
          testTimeout: 30_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
