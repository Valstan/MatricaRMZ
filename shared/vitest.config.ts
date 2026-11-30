import { defineConfig } from 'vitest/config';

import { resolveVitestMaxWorkers } from '../scripts/test/vitestWorkers';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Доля машины, а не вся машина: наборы монорепо делят процессор между собой.
    maxWorkers: resolveVitestMaxWorkers(),
  },
});
