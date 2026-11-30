import path from 'node:path';
import { defineConfig } from 'vitest/config';

import { resolveVitestMaxWorkers } from '../scripts/test/vitestWorkers';

export default defineConfig({
  resolve: {
    alias: {
      '@matricarmz/shared': path.resolve(__dirname, '../shared/src/index.ts'),
      '@matricarmz/ledger': path.resolve(__dirname, '../ledger/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 15_000,
    // Доля машины, а не вся машина: наборы монорепо делят процессор между собой.
    maxWorkers: resolveVitestMaxWorkers(),
  },
});
