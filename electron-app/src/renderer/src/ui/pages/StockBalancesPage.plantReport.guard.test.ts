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
    expect(PAGE).toContain('filtersSummary={printFiltersSummary}');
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
