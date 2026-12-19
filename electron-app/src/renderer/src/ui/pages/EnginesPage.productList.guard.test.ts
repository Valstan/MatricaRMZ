import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Э4 — РАЗДЕЛ «ПРОДУКЦИЯ» (нитка «карточка продукции»).
 *
 * Заказ владельца 17.12.2026: раздел «Двигатели» становится «Продукцией», а
 * «Изделия» живёт внутри него как ФИЛЬТР ВИДА (решение владельца зафиксировано
 * в плане нитки).
 *
 * Свойства, которые держит сторож:
 *
 *  1) **Вид экземпляра едет в строке списка.** Он живёт в строгой реплике
 *     карточки (`erp_engine_cards.product_type`), а НЕ в EAV: новых кодов
 *     атрибутов в EAV нет, и сборка EAV-значений карточки о нём не знает ⇒
 *     список берёт вид прямо из строки реплики. Если это перепутать, ступень
 *     покажет у всех «Двигатель», а фильтр «Изделие» не отберёт ни одной строки —
 *     и это выглядело бы как «изделий нет».
 *  2) **Пустое значение вида — это двигатель** (правило домена `productCard.ts`):
 *     карточки, заведённые до 17.12.2026, — это двигатели, и трактовать их
 *     иначе значило бы переписать живую историю завода. Поэтому в ступени нет
 *     отдельного значения «вид не задан», а сортировка идёт по доменному порядку
 *     (`PRODUCT_CARD_TYPES`), а не по алфавиту.
 *  3) **Колонка «Вид» видима по умолчанию** — новый признак, который прячут,
 *     оператор о нём не узнает.
 *  4) **Печать называет раздел так же, как экран** («Продукция»), иначе
 *     распечатка разошлась бы с тем, что на экране.
 */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('repo root with pnpm-workspace.yaml not found');
}
function src(rel: string): string {
  return readFileSync(join(repoRoot(), rel), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('electron-app/src/renderer/src/ui/pages/EnginesPage.tsx');
const FACETS = src('shared/src/domain/engineListFacets.ts');
const SERVICE = src('electron-app/src/main/services/engineService.ts');
const APP = src('electron-app/src/renderer/src/ui/App.tsx');

describe('раздел «Продукция» (Э4)', () => {
  it('раздел назван «Продукция» — и в меню, и в заголовке вкладки', () => {
    expect(APP).toContain("engines: 'Продукция'");
    expect(APP).not.toContain("engines: 'Двигатели'");
  });

  it('печать называет раздел так же, как экран', () => {
    expect(PAGE).toContain('Продукция, прошедшая этап:');
    expect(PAGE).not.toContain('Двигатели, прошедшая этап:');
  });

  it('ступень «Вид продукции» есть в общем движке фильтров', () => {
    expect(FACETS).toContain("| 'productType'");
    expect(FACETS).toContain("id: 'productType',");
    expect(FACETS).toContain("label: 'Вид продукции',");
    // Пустое значение — это двигатель: отдельного значения «вид не задан» тут нет.
    expect(FACETS).toContain('productCardTypeOf({ productType: e.productType })');
  });

  it('вид экземпляра едет в строке списка — из строгой реплики, а не из EAV', () => {
    expect(SERVICE).toContain('productType: strictCardLive?.productType ?? null');
    // Вида нет в EAV-сборке карточки: он приходит из `erp_engine_cards`.
    expect(SERVICE).not.toContain("'product_type',");
  });

  it('колонка «Вид» объявлена, сортируется и видна по умолчанию', () => {
    expect(PAGE).toContain("id: 'productType',");
    expect(PAGE).toContain("sortKey: 'productType'");
    expect(PAGE).toContain("case 'productType':");
    // Сортировка — по доменному порядку видов, а не по алфавиту.
    expect(PAGE).toContain('productTypeRank(a) - productTypeRank(b)');
    const hidden = /ENGINE_LIST_HIDDEN_BY_DEFAULT\s*=\s*\[(.*?)\]/s.exec(PAGE)?.[1] ?? '';
    expect(hidden, 'колонка «Вид» спрятана по умолчанию').not.toContain("'productType'");
  });
});
