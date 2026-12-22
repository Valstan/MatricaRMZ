import { describe, expect, it } from 'vitest';

import {
  normalizeRowNumberWidth,
  ROW_NUMBER_WIDTH_MAX,
  ROW_NUMBER_WIDTH_MIN,
} from './rowNumberWidth.js';

describe('ширина колонки нумерации', () => {
  it('нормализует число и держит границы', () => {
    expect(normalizeRowNumberWidth('64.4')).toBe(64);
    expect(normalizeRowNumberWidth(1)).toBe(ROW_NUMBER_WIDTH_MIN);
    expect(normalizeRowNumberWidth(9999)).toBe(ROW_NUMBER_WIDTH_MAX);
  });

  it('мусор и пустое значение — «авто»', () => {
    expect(normalizeRowNumberWidth(null)).toBeNull();
    expect(normalizeRowNumberWidth('')).toBeNull();
    expect(normalizeRowNumberWidth('широкая')).toBeNull();
  });
});
