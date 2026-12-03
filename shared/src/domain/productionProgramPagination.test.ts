import { describe, expect, it } from 'vitest';

import { buildProductionProgramPrintModel } from './productionProgram.js';
import {
  PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM,
  PRODUCTION_PROGRAM_PAGE_HEIGHT_MM,
  productionProgramPagination,
} from './productionProgramPagination.js';

/**
 * Разбивка плана по листам (промт КАРМАНА #876, п.9–10).
 *
 * Правило модуля: разбивку считает ПРОГРАММА, а не браузер. Программа сама режет
 * план на листы и вставляет в документ явные разрывы — поэтому предпросмотр и
 * бумага совпадают по построению.
 */

const PERIOD = { start: Date.UTC(2026, 11, 1, 12), end: Date.UTC(2026, 11, 31, 12) };

function modelWith(rowCount: number, perContract = 10) {
  const rows = [];
  for (let i = 0; i < rowCount; i += 1) {
    rows.push({
      id: `r${i}`,
      contractId: `c${Math.floor(i / perContract)}`,
      groupLabel: `Заказчик ${Math.floor(i / perContract)} · 1/1`,
      engineId: `e${i}`,
      engineMark: 'Д-245',
      engineNumber: String(i),
    });
  }
  return buildProductionProgramPrintModel({ title: 'ПП', shop: 'Цех № 1', period: PERIOD, rows });
}

const SIZES = { tableFontSize: 14, headerFontSize: 14, signatureFontSize: 14 };

describe('разбивка производственной программы по листам', () => {
  it('пустой план — один лист', () => {
    const model = buildProductionProgramPrintModel({ title: 'ПП', shop: 'Цех № 1', period: PERIOD, rows: [] });
    const pagination = productionProgramPagination(model, SIZES);
    expect(pagination.pageCount).toBe(1);
    expect(pagination.pages[0]?.signatures).toBe(true);
  });

  it('маленький план умещается в один лист', () => {
    const pagination = productionProgramPagination(modelWith(5), SIZES);
    expect(pagination.pageCount).toBe(1);
    expect(pagination.pages[0]?.rowCount).toBe(5);
  });

  it('большой план делится на листы, и подписи уезжают на последний', () => {
    const pagination = productionProgramPagination(modelWith(400), SIZES);
    expect(pagination.pageCount).toBeGreaterThan(1);
    // Подписи печатаются на последнем листе — и только там.
    const withSignatures = pagination.pages.filter((page) => page.signatures);
    expect(withSignatures).toHaveLength(1);
    expect(withSignatures[0]?.index).toBe(pagination.pageCount);
    // Строк на всех листах — ровно столько, сколько в плане.
    const total = pagination.pages.reduce((sum, page) => sum + page.rowCount, 0);
    expect(total).toBe(400);
  });

  it('кегль влияет на число листов: крупнее шрифт — больше листов', () => {
    const model = modelWith(120);
    const small = productionProgramPagination(model, { ...SIZES, tableFontSize: 8 });
    const big = productionProgramPagination(model, { ...SIZES, tableFontSize: 18 });
    expect(big.pageCount).toBeGreaterThan(small.pageCount);
  });

  it('поля листа учитываются: широкие поля — меньше места на строки', () => {
    const model = modelWith(120);
    const narrow = productionProgramPagination(model, { ...SIZES, marginMm: 6 });
    const wide = productionProgramPagination(model, { ...SIZES, marginMm: 25 });
    expect(wide.pageCount).toBeGreaterThan(narrow.pageCount);
  });

  it('блок договора не рвётся, если он влезает на лист', () => {
    // 10 строк одного договора — влезают в лист целиком.
    const pagination = productionProgramPagination(modelWith(10, 10), SIZES);
    const blocks = pagination.pages.flatMap((page) => page.groups);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.continued).toBe(false);
    expect(blocks[0]?.rowCount).toBe(10);
  });

  it('лист — это полоса A4 альбомной ориентации', () => {
    expect(PRODUCTION_PROGRAM_PAGE_HEIGHT_MM).toBe(210);
    expect(PRODUCTION_PROGRAM_DEFAULT_MARGIN_MM).toBe(12.7);
  });
});
