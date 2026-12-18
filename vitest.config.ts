import { defineConfig } from 'vitest/config';

// Unit tests run by default (`npm test`). The live suite hits a running openchan
// (OPENCHAN_URL, default https://openchan.app) and runs with `npm run test:live`.
export default defineConfig({
  test: {
    include: process.env.OPENCHAN_LIVE ? ['test/live/**/*.test.ts'] : ['test/*.test.ts'],
    testTimeout: process.env.OPENCHAN_LIVE ? 60_000 : 5_000,
    reporters: ['default'],
  },
});
