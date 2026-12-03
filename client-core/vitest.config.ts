// Тесты пакета клиентского ядра.
//
// Ядро — общий дом переносимых правил, поэтому тесты живут рядом с телом
// правила, а не в пакете-потребителе: иначе «правило сломали» и «тест в другом
// пакете» уедут в разные нитки (ADR-0011: один пишущий агент — одно дерево).
import { defineConfig } from 'vitest/config';

import { resolveVitestMaxWorkers } from '../scripts/test/vitestWorkers';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Доля машины, а не вся машина: наборы монорепо делят процессор между собой
    // (electron-app/src/main/services/testIsolation.guard.test.ts сторожит это).
    maxWorkers: resolveVitestMaxWorkers(),
  },
});
