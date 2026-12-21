import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э7.1 — печатная форма карточки ИЗДЕЛИЯ (совет Печатника 2026-12-21,
 * `docs/council/2026-12-21-product-print-forms/99-verdict.md`).
 *
 * Сторож держит решения совета:
 *  · печать изделия идёт **тем же путём** (печать карточки), отдельной печатной системы и
 *    отдельного `entityKey` не заводим;
 *  · у изделия свой заголовок («Карточка изделия») и изделиевые строки ПЕРВЫМИ;
 *  · блок «Склад» — где изделие лежит (остаток позиции по локациям), с оговоркой, что
 *    источник данных печати — реплика клиента, а истина — сервер;
 *  · остаток недоступен ⇒ форма говорит об этом, а не молчит.
 */

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const CARD = src('./EngineDetailsPage.tsx');
const PRINT_FORM = src('../../../../../../shared/src/domain/printForms.ts');

describe('Э7.1: печатная форма карточки изделия', () => {
  it('изделие печатается тем же путём, отдельного entityKey не заводим', () => {
    expect(CARD).toContain('printEngineReport(');
    expect(PRINT_FORM).not.toContain("'product_card'");
    // Ключ формы карточки остаётся общим (`engine_card`) — печать одна, бланк разный.
    expect(PRINT_FORM).toContain("'engine_card'");
  });

  it('у изделия свой заголовок и подзаголовок с номером изделия', () => {
    expect(CARD).toContain("title: 'Карточка изделия'");
    expect(CARD).toContain('Номер изделия: ${productNumber}');
    // Заголовок двигателя по-прежнему свой: одна функция — два бланка.
    expect(CARD).toContain("options?.title ?? 'Карточка двигателя'");
  });

  it('изделиевые строки идут первыми', () => {
    const at = CARD.indexOf('const productPrintRows');
    expect(at, 'изделиевых строк печати нет — сторож ослеп').toBeGreaterThan(-1);
    const block = CARD.slice(at, at + 1900);
    expect(block).toContain("['Наименование изделия', productName]");
    expect(block).toContain("['Номер изделия', productNumber]");
    expect(block).toContain("['Вид экземпляра'");
    expect(block).toContain("['Вид работ'");
    // Жизненный цикл изделия печатается: по этапу строится срез «продукция на заводе» (Э6.1c).
    expect(block).toContain("['Начат ремонт'");
    expect(block).toContain("['Отремонтирован'");
    expect(block).toContain("['Дата отгрузки'");
    expect(block).toContain("['Принято заказчиком'");
    // У изделия печатаются изделиевые строки, а не двигательные.
    expect(CARD).toContain('isProduct ? productPrintRows : orderedPrintRows');
  });

  it('блок «Склад» печатает остаток по локациям и говорит, откуда он', () => {
    expect(CARD).toContain("title: 'Склад'");
    expect(CARD).toContain('источник истины — сервер');
    expect(CARD).toContain('stockList({ nomenclatureId: props.engineId');
    // Остаток недоступен — форма говорит об этом, а не молчит.
    expect(CARD).toContain('Остаток недоступен');
  });
});
