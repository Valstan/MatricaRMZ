import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Э4.2 — ДВИГАТЕЛЕ-СПЕЦИФИЧНЫЕ КОЛОНКИ И ВКЛАДКИ ПО ВИДУ ПРОДУКЦИИ.
 *
 * Пункт 2 шага Э4 плана нитки: «двигателе-специфичные колонки/вкладки скрываются по
 * виду продукции». Карточка изделия или детали — это та же строка реплики
 * `erp_engine_cards`, но с `product_type` = product/part, и марки двигателя, вида
 * «ГОЗ/гражданский» и паспорта двигателя у неё нет.
 *
 * Что держит сторож:
 *
 *  1) **Колонки двигателя уходят из показа и из шапки ОДНОВРЕМЕННО.** Шапка рисуется
 *     по своему списку (`allInOrder`), тело — по `visibleColumns`. Если убрать колонку
 *     только из тела, шапка и тело разъедутся: в шапке колонка есть, а ячеек под ней
 *     нет (таблица разъезжается — это уже случалось в этом списке).
 *  2) **Колонки НЕ убираются из `allColumns`.** Оттуда берётся `allColumnIds` для
 *     раскладки колонок, а `useColumnLayout` при изменении набора id нормализует
 *     порядок и выкидывает неизвестные ⇒ оператор потерял бы место своих колонок при
 *     возврате к смешанному списку.
 *  3) **Решение — по доменному правилу** (`productTypeSelectionHasOnlyNonEngine`):
 *     пустой отбор — это смешанный список, а не «только изделия».
 *  4) **В карточке скрывается вкладка «Паспорт»** — паспорт двигателя. «Вид
 *     двигателя» тоже спрятан у изделия — но только потому, что дверь записи
 *     (`engineKindRequirement`) с видами экземпляра знакома (Э4.3): у изделия вида
 *     двигателя нет, и требовать его нельзя — иначе карточку изделия не сохранить,
 *     а это упрётся в офлайн-приём изделия (Э5).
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
const CARD = src('electron-app/src/renderer/src/ui/pages/EngineDetailsPage.tsx');
const DOMAIN = src('shared/src/domain/productCard.ts');

describe('Э4.2: колонки и вкладки двигателя по виду продукции', () => {
  it('решение живёт в домене, а не в странице', () => {
    expect(DOMAIN).toContain('export function productTypeSelectionHasOnlyNonEngine');
    expect(PAGE).toContain('productTypeSelectionHasOnlyNonEngine(facets.productType)');
  });

  it('колонки двигателя названы явно и уходят из показа', () => {
    expect(PAGE).toContain("const ENGINE_ONLY_COLUMN_IDS = new Set(['engineBrand', 'kind'])");
    // Тело (visibleColumns) и шапка (allInOrder) — оба.
    const bodyGate = PAGE.slice(PAGE.indexOf('const visibleColumns = useMemo('));
    expect(bodyGate).toContain('!engineOnlyColumnsHidden || !ENGINE_ONLY_COLUMN_IDS.has(col.id)');
    const headerGate = PAGE.slice(PAGE.indexOf('function renderTableHeader()'));
    expect(headerGate).toContain('!engineOnlyColumnsHidden || !ENGINE_ONLY_COLUMN_IDS.has(col.id)');
  });

  it('колонки остаются в allColumns — раскладка оператора не ломается', () => {
    // Список колонок не перечисляет ENGINE_ONLY_COLUMN_IDS: сужение набора id
    // выкинуло бы их из порядка, сохранённого `useColumnLayout`.
    const columnsBlock = PAGE.slice(PAGE.indexOf('const allColumns = useMemo'), PAGE.indexOf('const allColumnIds = useMemo'));
    expect(columnsBlock).not.toContain('ENGINE_ONLY_COLUMN_IDS');
    expect(PAGE).toContain('const allColumnIds = useMemo(() => [...LIST_NUMBER_COLUMN_IDS, ...allColumns.map((c) => c.id)], [allColumns]);');
  });

  it('в карточке изделия нет вкладки «Паспорт» двигателя', () => {
    // Ключи — списком-константой, а не сравнением по одному: так же, как вкладки под
    // правом на операции (`OPERATIONS_ONLY_TABS`). Перечисление ключей тихо ломается
    // забытым ключом — новая «двигателе-специфичная» вкладка откроется изделиям.
    expect(CARD).toContain("const ENGINE_ONLY_TABS = new Set<EngineCardTab>(['passport'])");
    expect(CARD).toContain(".filter((t) => !ENGINE_ONLY_TABS.has(t.key) || productType === 'engine')");
  });

  it('переключение вида не оставляет открытой вкладку без вкладки в списке', () => {
    // Оператор переключил вид карточки, пока был открыт «Паспорт»: вкладка ушла из
    // списка ⇒ активной вкладки без своей вкладки остаться не должно.
    expect(CARD).toContain("if (productType !== 'engine' && activeTab === 'passport') setActiveTab('main');");
    expect(CARD).toContain("hidden={activeTab !== 'passport' || productType !== 'engine'}");
  });

  it('вид двигателя в карточке у изделия спрятан — дверь записи его у изделия не спрашивает', () => {
    // Э4.3: дверь записи (`engineKindRequirement`) знает про `product_type` — у изделия
    // вида двигателя нет, и требовать его нельзя (иначе карточку изделия не сохранить,
    // а это упрётся в офлайн-приём изделия, Э5). Поэтому поле и предупреждение
    // «вид обязателен» у изделия не показываются.
    const kindDomain = src('shared/src/domain/engineKind.ts');
    expect(kindDomain).toContain('export function engineKindRequirement');
    expect(kindDomain).toContain('productType');
    expect(kindDomain).toContain("source: 'not_required'");
    // Поле «Вид двигателя» — только у вида «двигатель».
    expect(CARD).toContain("productType === 'engine'");
    expect(CARD).toContain("code: 'engine_kind',");
    // Предупреждение «вид обязателен» внутри того же блока — значит, у изделия его нет.
    const kindBlock = CARD.slice(CARD.indexOf("code: 'engine_kind',"));
    expect(kindBlock).toContain('data-engine-kind-required');
  });
});
