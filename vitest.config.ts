import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    testTimeout: 30_000,
    pool: 'forks',
    // Tests must never touch the real ~/.projectbrain registry.
    env: { PROJECTBRAIN_HOME: join(tmpdir(), `pb-test-home-${process.pid}`) },
  },
});
