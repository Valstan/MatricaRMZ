import { describe, expect, it } from 'vitest';

import {
  columnWidthsOverflowMm,
  fitColumnWidthsToStrip,
  moveColumnBoundaryMm,
  roundColumnWidthsMm,
  setColumnWidthMm,
} from './printColumnWidths.js';

/**
 * Ширины колонок печатной формы — чистые функции.
 *
 * Правило, которое тут проверяется, и есть суть заказа владельца: тянешь
 * разделитель мышью — ширина колонок меняется, но СУММА остаётся равной полосе
 * набора. Иначе таблица уезжает под обрез и колонка «№» превращается в многоточие.
 */
describe('moveColumnBoundaryMm', () => {
  it('граница вправо — левая шире, правая уже', () => {
    const widths = moveColumnBoundaryMm([10, 20, 30], 0, 5);
    expect(widths[0]).toBeCloseTo(15, 6);
    expect(widths[1]).toBeCloseTo(15, 6);
    expect(widths[2]).toBeCloseTo(30, 6);
  });

  it('сумма ширин не меняется', () => {
    const before = [10, 20, 30];
    const after = moveColumnBoundaryMm(before, 1, -7.5);
    expect(after.reduce((s, w) => s + w, 0)).toBeCloseTo(before.reduce((s, w) => s + w, 0), 6);
  });

  it('колонка не сжимается ниже минимума', () => {
    const widths = moveColumnBoundaryMm([10, 20], 0, -100);
    expect(widths[0]).toBeGreaterThanOrEqual(4);
    expect(widths[1]).toBeCloseTo(26, 6);
  });

  it('за правым краем ничего не происходит', () => {
    const before = [10, 20];
    expect(moveColumnBoundaryMm(before, 1, 5)).toEqual(before);
    expect(moveColumnBoundaryMm(before, -1, 5)).toEqual(before);
  });
});

describe('setColumnWidthMm', () => {
  it('ширина задаётся цифрой, разницу берёт сосед справа', () => {
    const widths = setColumnWidthMm([10, 20, 30], 0, 25);
    expect(widths[0]).toBeCloseTo(25, 6);
    expect(widths[1]).toBeCloseTo(5, 6);
    expect(widths.reduce((s, w) => s + w, 0)).toBeCloseTo(60, 6);
  });

  it('сумма ширин не меняется', () => {
    const before = [10, 20, 30];
    const after = setColumnWidthMm(before, 1, 33);
    expect(after.reduce((s, w) => s + w, 0)).toBeCloseTo(before.reduce((s, w) => s + w, 0), 6);
  });

  it('последняя колонка берёт разницу у соседа слева', () => {
    const widths = setColumnWidthMm([10, 20, 30], 2, 25);
    expect(widths[2]).toBeCloseTo(25, 6);
    expect(widths[1]).toBeCloseTo(25, 6);
    expect(widths.reduce((s, w) => s + w, 0)).toBeCloseTo(60, 6);
  });

  it('ширина меньше минимума не принимается', () => {
    const widths = setColumnWidthMm([10, 20], 0, 1);
    expect(widths[0]).toBeCloseTo(4, 6);
  });
});

describe('fitColumnWidthsToStrip', () => {
  it('не хватает места — лишнее раздаётся пропорционально', () => {
    const { widths, fits } = fitColumnWidthsToStrip([10, 10], 30);
    expect(fits).toBe(true);
    expect(widths[0]).toBeCloseTo(15, 6);
    expect(widths[1]).toBeCloseTo(15, 6);
  });

  it('места больше — излишек снимается с широких колонок', () => {
    const { widths, fits } = fitColumnWidthsToStrip([100, 10], 50);
    expect(fits).toBe(true);
    expect(widths[1]).toBeGreaterThanOrEqual(4);
    expect(widths.reduce((s, w) => s + w, 0)).toBeCloseTo(50, 6);
  });

  it('не помещается в полосу — честно говорим, что не помещается', () => {
    const { fits } = fitColumnWidthsToStrip([4, 4], 6);
    expect(fits).toBe(false);
  });
});

describe('columnWidthsOverflowMm', () => {
  it('помещаются — ноль', () => {
    expect(columnWidthsOverflowMm([50, 50], 100)).toBe(0);
  });

  it('вылезают — на сколько именно', () => {
    expect(columnWidthsOverflowMm([60, 50], 100)).toBeCloseTo(10, 2);
  });
});

describe('roundColumnWidthsMm', () => {
  it('до десятых', () => {
    expect(roundColumnWidthsMm([1.234, 2.345])).toEqual([1.2, 2.3]);
  });
});
