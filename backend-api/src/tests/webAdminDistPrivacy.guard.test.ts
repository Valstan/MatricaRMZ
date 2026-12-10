import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// `web-admin/dist` раздаётся публично через `express.static`, а URL карты кода
// угадывается из имени JS-файла — поэтому `sourcemap: 'hidden'` не лечит
// (файл всё равно лежит в dist и отдаётся по прямому URL), только не выпускать.
//
// ГДЕ СМОТРИТ ГЕЙТ. Правило сборки веб-оболочки живёт в одном файле
// (`web-admin/vite.shell.config.ts`) — из него собраны и прод (`vite.config.ts`),
// и стенд (`vite.web.config.ts`). Поэтому и карту кода проверяем там же: если
// смотреть только в прод-обёртке, гейт начнёт проверять правило, которого там
// нет, — и станет врать (сборка отдаст карту, а гейт зелёный).
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const SHELL_CONFIG = src('../../../web-admin/vite.shell.config.ts');
const PROD_CONFIG = src('../../../web-admin/vite.config.ts');

describe('карты кода админки не уезжают на прод', () => {
  it('сборка web-admin не выпускает sourcemap', () => {
    expect(SHELL_CONFIG).toContain('sourcemap: false');
    expect(SHELL_CONFIG).not.toContain('sourcemap: true');
    expect(SHELL_CONFIG).not.toContain("sourcemap: 'hidden'");
  });

  it('прод-сборка идёт от общего правила, а не от своей копии', () => {
    // Своя копия правила в прод-обёртке разъехалась бы тихо: карта кода уехала бы
    // на прод, а стендная сборка вела бы себя иначе.
    expect(PROD_CONFIG).toContain('createShellConfig');
    expect(PROD_CONFIG).not.toContain('sourcemap');
  });
});
