import { describe, expect, it } from 'vitest';

import {
  fitWidthsToStrip,
  mmToPx,
  PRINT_MIN_COLUMN_MM,
  PRINT_MM_PER_PX,
  PRINT_MM_PER_PT,
  pxToMm,
  resolvePrintSheet,
  roundWidthsToStrip,
} from './printSheet.js';

describe('resolvePrintSheet', () => {
  it('книжная A4: полоса набора = бумага минус поля', () => {
    const sheet = resolvePrintSheet('portrait', 12);
    expect(sheet.pageWidthMm).toBe(210);
    expect(sheet.pageHeightMm).toBe(297);
    expect(sheet.printableWidthMm).toBe(186);
    expect(sheet.printableHeightMm).toBe(273);
  });

  it('альбомная A4: полоса набора по ширине 297 мм', () => {
    const sheet = resolvePrintSheet('landscape', 12.7);
    expect(sheet.pageWidthMm).toBe(297);
    expect(sheet.pageHeightMm).toBe(210);
    expect(sheet.printableWidthMm).toBeCloseTo(271.6, 5);
  });

  it('поля по умолчанию — общие настройки печати (12 мм)', () => {
    expect(resolvePrintSheet('portrait').marginMm).toBe(12);
    expect(resolvePrintSheet('portrait').printableWidthMm).toBe(186);
  });

  it('безопасная дробь: не-число — поле по умолчанию', () => {
    const sheet = resolvePrintSheet('portrait', Number.NaN);
    expect(sheet.marginMm).toBe(12);
    expect(sheet.printableWidthMm).toBe(186);
  });
});

describe('переводы мм ⇄ px', () => {
  it('96 dpi: 1 мм = 96/25,4 px', () => {
    expect(mmToPx(25.4)).toBeCloseTo(96, 6);
    expect(pxToMm(96)).toBeCloseTo(25.4, 6);
  });

  it('константы совпадают с переводом', () => {
    expect(PRINT_MM_PER_PX).toBeCloseTo(25.4 / 96, 12);
    expect(PRINT_MM_PER_PT).toBeCloseTo(25.4 / 72, 12);
    // PRINT_MM_PER_PX — это МИЛЛИМЕТРОВ НА ПИКСЕЛЬ, поэтому px = мм / константа.
    expect(mmToPx(10)).toBeCloseTo(10 / PRINT_MM_PER_PX, 8);
    expect(pxToMm(96)).toBeCloseTo(96 * PRINT_MM_PER_PX, 8);
  });
});

describe('fitWidthsToStrip', () => {
  it('сумма меньше полосы — лишнее делится пропорционально (как table-layout: fixed)', () => {
    const widths = fitWidthsToStrip([10, 10], 30);
    expect(widths[0]).toBeCloseTo(15, 6);
    expect(widths[1]).toBeCloseTo(15, 6);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(30, 6);
  });

  it('сумма больше полосы — излишек снимается пропорционально «избытку» каждой колонки', () => {
    const widths = fitWidthsToStrip([100, 10], 50);
    // Избыток считается от минимума: 100−4=96 и 10−4=6, всего 102.
    // Излишек 60 делится между ними пропорционально этому избытку.
    expect(widths[0]).toBeCloseTo(100 - (60 * 96) / 102, 6);
    expect(widths[1]).toBeCloseTo(10 - (60 * 6) / 102, 6);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(50, 6);
  });

  it('колонка на минимуме не уходит ниже минимума, даже если полоса уже не помещается', () => {
    const widths = fitWidthsToStrip([20, 6, 6], 10);
    for (const w of widths) expect(w).toBeGreaterThanOrEqual(PRINT_MIN_COLUMN_MM - 1e-9);
    // Полоса не помещается — сумма больше неё: обрезать ниже минимума нельзя.
    expect(widths.reduce((a, b) => a + b, 0)).toBeGreaterThan(10);
  });

  it('пустой список — пустой результат', () => {
    expect(fitWidthsToStrip([], 100)).toEqual([]);
  });

  it('нулевые ширины не ломают расчёт', () => {
    const widths = fitWidthsToStrip([0, 10], 20);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(20, 6);
  });
});

describe('roundWidthsToStrip', () => {
  it('после округления сумма равна полосе набора', () => {
    const widths = roundWidthsToStrip([16.04, 16.04, 68.04, 42.04, 52.04, 24.04, 53.04], 271);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(271, 6);
  });

  it('остаток добирается самой узкой колонкой', () => {
    const widths = roundWidthsToStrip([10.04, 20.04], 30);
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(30, 6);
    expect(widths[0]).toBeLessThan(widths[1]!);
  });

  it('пустой список — пустой результат', () => {
    expect(roundWidthsToStrip([], 100)).toEqual([]);
  });
});
