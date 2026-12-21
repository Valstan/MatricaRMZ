import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э7.2 — отчёт «Продукция на заводе» (совет Печатника 2026-12-21,
 * `docs/council/2026-12-21-product-print-forms/99-verdict.md`).
 *
 * Отчёт = **остаток (из склада) + этап (из карточки)**; печатается общим механизмом
 * печати списков (`ListPrintDialog`) — отдельную печатную систему не заводим.
 */

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const PAGE = src('./StockBalancesPage.tsx');

describe('Э7.2: отчёт «Продукция на заводе»', () => {
  it('печать идёт общим механизмом печати списков', () => {
    expect(PAGE).toContain('<ListPrintDialog');
    expect(PAGE).toContain("storageKey=\"list:stockBalances:printFields\"");
    expect(PAGE).toContain('data-print-balances');
  });

  it('при фильтре «только изделия» отчёт называется «Продукция на заводе»', () => {
    expect(PAGE).toContain("title={productOnly ? 'Продукция на заводе' : 'Остатки склада'}");
    expect(PAGE).toContain('Только изделия (продукция на заводе)');
  });

  it('в отчёте есть номер изделия и этап — оба из карточки', () => {
    expect(PAGE).toContain("id: 'productNumber'");
    expect(PAGE).toContain('window.matrica.engines.list()');
    expect(PAGE).toContain('window.matrica.engines.get(id)');
    expect(PAGE).toContain("id: 'stage'");
    expect(PAGE).toContain('productStageLabel(');
  });

  it('этап считается по кодам статусов карточки (дата или флаг)', () => {
    expect(PAGE).toContain('statusDateCode(code)');
    expect(PAGE).toContain("passed('status_repaired')");
    expect(PAGE).toContain("passed('status_customer_sent')");
    expect(PAGE).toContain("passed('status_repair_started')");
  });
});

/**
 * Шапка печатного листа обязана называть ВЕСЬ отбор, а не один его пункт.
 *
 * Дефект, найденный UI-смоуком 21.12.2026: легенда листа собиралась руками и знала только
 * «Только изделия (продукция на заводе)». Оператор, отфильтровавший остатки по складу и по
 * поиску, уносил на бумагу лист, на котором не сказано, по какому отбору он собран, — а
 * это ровно тот отбор, ради которого лист и печатают.
 */
describe('Э7.2: шапка печатного листа называет отбор', () => {
  it('отбор описан общим способом, а не собран руками', () => {
    expect(PAGE).toContain('describeFacetSelection');
    expect(PAGE).toContain('filtersSummary={describeFacetSelection(');
    // Ручная легенда из одного пункта — та самая поломка.
    expect(PAGE).not.toContain("filtersSummary={productOnly ? ['Только изделия (продукция на заводе)'] : []}");
  });

  it('в отборе названы все фильтры раздела', () => {
    expect(PAGE).toContain('Склад: ${lookupLabelById(lookups.warehouses, warehouseId)');
    expect(PAGE).toContain('Номенклатура: ${');
    expect(PAGE).toContain('Тип: ${ITEM_TYPE_FILTER_LABELS[itemTypeFilter]');
    expect(PAGE).toContain('Категория: ${CATEGORY_FILTER_LABELS[categoryFilter]');
    expect(PAGE).toContain('Только ниже минимального');
    expect(PAGE).toContain('Только изделия (продукция на заводе)');
    expect(PAGE).toContain('Свод по обобщённым позициям');
    // Поиск приходит общим описателем — отдельной строкой «Поиск: «…»».
    expect(PAGE).toContain('search: query');
  });
});

/**
 * Выгрузка в Word/Excel из «Остатков склада» (решение владельца 21.12.2026) — как у
 * остальных списков: те же колонки, те же строки и тот же отбор, что в печати.
 */
describe('Э7.2: выгрузка остатков в Word/Excel', () => {
  it('кнопки выгрузки стоят в разделе', () => {
    expect(PAGE).toContain('<ListExportButtons');
  });

  it('выгрузка берёт те же колонки, строки и отбор, что печать', () => {
    const exportBlock = PAGE.slice(PAGE.indexOf('<ListExportButtons'));
    const block = exportBlock.slice(0, exportBlock.indexOf('/>') + 2);
    expect(block, 'колонки выгрузки собраны мимо печатных').toContain('columns={printColumns}');
    expect(block, 'выгрузка не знает, какие строки выгружать').toContain('rows={');
    expect(block, 'выгрузка не знает, что выбрано').toContain('selectedRows={');
    expect(block, 'колонки на экране у выгрузки свои').toContain('visibleColumnIds=');
    expect(block, 'выгрузка не называет отбор').toContain('filtersSummary={describeFacetSelection(');
  });

  it('печать и выгрузка помнят один и тот же набор колонок', () => {
    const keys = [...PAGE.matchAll(/storageKey=(\{[^}]*\}?"[^"]*"|\{[^}]*\}|"[^"]*")/g)].map((m) => m[1]);
    expect(keys.length, 'ключей памяти колонок не два').toBe(2);
    expect(new Set(keys).size, 'печать и выгрузка помнят колонки порознь').toBe(1);
  });

  /**
   * Данные карточек (номер изделия и этап) готовит общий путь — и для печати, и для
   * выгрузки.
   *
   * Дефект, найденный UI-смоуком 21.12.2026: выгрузка монтировала СВОЮ форму печати и
   * подготовку карточек не вызывала ⇒ в Excel/Word колонки «Номер изделия» и «Этап»
   * уезжали пустыми, хотя в печати те же колонки были заполнены.
   */
  it('выгрузка готовит те же данные, что печать', () => {
    expect(PAGE).toContain('const prepareReportData = async () => {');
    expect(PAGE).toContain('await prepareReportData();');
    // Окно печати у раздела ОДНО: кнопки выгрузки зовут его же (владелец 05.12.2026).
    expect(PAGE).toContain('onOpenForm={(target) => void openExportForm(target)}');
    expect(PAGE).toContain('target={printTarget}');
    // Колонки отчёта зависят от подготовленных данных — иначе они остались бы пустыми.
    expect(PAGE).toContain('}, [productOnly, productNumberByCard, stageByCard]);');
  });

  /**
   * Отказ в подготовке данных не оставляет кнопку «В Excel» мёртвой: окно печати всё
   * равно открывается, а отчёт говорит, чего в нём не хватает.
   */
  it('отказ в подготовке не оставляет кнопку выгрузки мёртвой', () => {
    expect(PAGE).toContain('catch (e) {');
    expect(PAGE).toContain('Номер изделия и этап не подгрузились');
    // Сообщение — в отдельном поле: `status` перетирается перезагрузкой списка, и
    // оператор не увидел бы, чего в отчёте не хватает.
    expect(PAGE).toContain('setReportDataError(');
    expect(PAGE).toContain('data-report-data-error=""');
  });
});
