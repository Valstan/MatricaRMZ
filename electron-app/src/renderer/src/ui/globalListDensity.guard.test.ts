import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Высота строк и шапок списков — под кегль, а не «просто пошире» (владелец 22.12.2026:
// «на экран могло войти 20 строк, а входит всего 15»). Правило ломается молча: список
// работает, просто снова съедает экран. Сторож держит три числа: line-height ячеек,
// добавку к отступу шапки и планшетную базу вертикального отступа строки.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const CSS = src('./global.css');
const APP = src('./App.tsx');

describe('плотность строк и шапок списков под кегль', () => {
  it('ячейки строк и шапки наследуют line-height 1.2, а не раздутые 1.35 от body', () => {
    expect(CSS).toMatch(/table\.list-table th,\s*\ntable\.list-table td \{[\s\S]*?line-height: 1\.2;/);
  });

  it('шапка выше строки данных только на 1px, а не на 2px', () => {
    expect(CSS).toContain('padding: calc(var(--list-row-padding-y) + 1px) var(--list-row-padding-x) !important;');
    expect(CSS).toContain('padding: var(--list-row-padding-y) var(--list-row-padding-x) !important;');
    expect(CSS).not.toContain('calc(var(--list-row-padding-y) + 2px)');
  });

  it('планшетная база вертикального отступа строки — 4px, а не 10px', () => {
    expect(APP).toMatch(/tablet: \{[^\n]*rowPadY: 4,/);
    expect(APP).not.toMatch(/tablet: \{[^\n]*rowPadY: 10,/);
  });
});
