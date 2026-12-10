import { describe, expect, it } from 'vitest';

import { MIN_COLUMN_WIDTH, planColumnResize, type ColumnWidthSnapshot } from './columnWidthRedistribution.js';

/**
 * Модель раскладки: последняя видимая колонка — жадная (забирает остаток окна),
 * остальные держат ширину по содержимому. Место при перетаскивании делится
 * поровну между колонками справа.
 */
const COLUMNS: ColumnWidthSnapshot[] = [
  { id: 'a', width: 100 },
  { id: 'b', width: 200 },
  { id: 'c', width: 500 },
];

describe('columnWidthRedistribution: место делится между колонками справа', () => {
  it('сузили колонку — освободившееся место поровну забирают колонки справа', () => {
    const plan = planColumnResize({
      columnId: 'a',
      targetWidth: 60,
      columns: COLUMNS,
      availableWidth: 800,
    });
    expect(plan.appliedWidth).toBe(60);
    expect(plan.widths['a']).toBe(60);
    // 40 px свободного места делятся поровну между b и жадной c: b получает свою
    // долю явно, жадная c забирает остаток сама (явной ширины у неё нет).
    expect(plan.widths['b']).toBe(220);
    expect(plan.widths['c']).toBeUndefined();
  });

  it('сузили предпоследнюю — освободившееся место целиком забирает жадная колонка', () => {
    const plan = planColumnResize({
      columnId: 'b',
      targetWidth: 100,
      columns: COLUMNS,
      availableWidth: 800,
    });
    expect(plan.widths['b']).toBe(100);
    expect(plan.widths['c']).toBeUndefined();
  });

  it('расширили — место поровну берётся у колонок справа', () => {
    const plan = planColumnResize({
      columnId: 'a',
      targetWidth: 200,
      columns: COLUMNS,
      availableWidth: 800,
    });
    expect(plan.appliedWidth).toBe(200);
    expect(plan.widths['a']).toBe(200);
    // 100 px делятся поровну между b и жадной c: b отдаёт свою долю явно.
    expect(plan.widths['b']).toBe(150);
    expect(plan.widths['c']).toBeUndefined();
  });

  it('расширили — колонки справа не сжимаются ниже минимальной ширины', () => {
    const plan = planColumnResize({
      columnId: 'a',
      targetWidth: 600,
      columns: [
        { id: 'a', width: 100 },
        { id: 'b', width: 60 },
        { id: 'c', width: 500 },
      ],
      availableWidth: 700,
    });
    expect(plan.widths['b']).toBeGreaterThanOrEqual(MIN_COLUMN_WIDTH);
  });

  it('за правый край ничего не вылезает: места не хватило — ширина ограничена', () => {
    const plan = planColumnResize({
      columnId: 'a',
      targetWidth: 900,
      columns: COLUMNS,
      availableWidth: 800,
    });
    expect(plan.appliedWidth).toBeLessThan(900);
    // Жадная последняя колонка явной ширины не имеет: её ширина — остаток окна.
    // Считаем итог так же, как её считает браузер: остаток = окно минус прочие.
    const others = COLUMNS.filter((column) => column.id !== 'c').reduce((acc, column) => {
      if (column.id === 'a') return acc + (plan.widths['a'] ?? column.width);
      return acc + (plan.widths[column.id] ?? column.width);
    }, 0);
    const greedy = 800 - others;
    expect(greedy).toBeGreaterThanOrEqual(0);
    expect(others + greedy).toBeLessThanOrEqual(800);
  });

  it('тянут жадную (последнюю) колонку — она просто не вылезает за край', () => {
    const plan = planColumnResize({
      columnId: 'c',
      targetWidth: 900,
      columns: COLUMNS,
      availableWidth: 800,
    });
    // Слева 100 + 200 = 300, окно 800 ⇒ жадной колонке достаётся 500.
    expect(plan.appliedWidth).toBe(500);
    expect(plan.widths['c']).toBe(500);
  });

  it('ширину нельзя сделать меньше минимальной', () => {
    const plan = planColumnResize({ columnId: 'a', targetWidth: 5, columns: COLUMNS, availableWidth: 800 });
    expect(plan.appliedWidth).toBe(MIN_COLUMN_WIDTH);
  });

  it('колонки нет в снимке — ведём только её', () => {
    const plan = planColumnResize({ columnId: 'zzz', targetWidth: 150, columns: COLUMNS, availableWidth: 800 });
    expect(plan.widths).toEqual({ zzz: 150 });
    expect(plan.appliedWidth).toBe(150);
  });

  it('ширину не меняли — план пустой', () => {
    const plan = planColumnResize({ columnId: 'b', targetWidth: 200, columns: COLUMNS, availableWidth: 800 });
    expect(plan.widths).toEqual({});
    expect(plan.appliedWidth).toBe(200);
  });
});
