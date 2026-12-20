import { describe, expect, it } from 'vitest';

import {
  PRODUCT_CARD_NUMBER_PREFIX,
  formatProductCardNumber,
  parseProductCardNumber,
  productCardNumberSortKey,
} from './productCardNumber.js';

/**
 * Номер карточки изделия (`ИЗД12`) — по образцу номера карточки двигателя
 * (`RMZ451`): номер принадлежит созданию карточки и не переиспользуется никогда.
 *
 * Формат — дефолт: владелец потребовал авто-выпуск номера сервером (17.12.2026), а
 * формат не задавал («правим без отдельного вопроса»).
 */
describe('номер карточки изделия', () => {
  it('префикс и формат — как у номера РМЗ', () => {
    expect(PRODUCT_CARD_NUMBER_PREFIX).toBe('ИЗД');
    expect(formatProductCardNumber(12)).toBe('ИЗД12');
    expect(formatProductCardNumber(451)).toBe('ИЗД451');
  });

  it('номера нет — пустая строка, а не ноль и не «ИЗД0»', () => {
    expect(formatProductCardNumber(null)).toBe('');
    expect(formatProductCardNumber(undefined)).toBe('');
    expect(formatProductCardNumber(0)).toBe('');
    expect(formatProductCardNumber(-3)).toBe('');
    expect(formatProductCardNumber(1.5)).toBe('');
  });

  it('разбор номера: «ИЗД12» → 12, регистр и пробелы не важны', () => {
    expect(parseProductCardNumber('ИЗД12')).toBe(12);
    expect(parseProductCardNumber('  изд451 ')).toBe(451);
  });

  it('голое число номером не является — это может быть документный номер', () => {
    expect(parseProductCardNumber('12')).toBeNull();
    expect(parseProductCardNumber('RMZ12')).toBeNull();
    expect(parseProductCardNumber('')).toBeNull();
    expect(parseProductCardNumber(null)).toBeNull();
  });

  it('ключ сортировки — дополненный нулями, иначе ИЗД100 встанет раньше ИЗД12', () => {
    expect(productCardNumberSortKey(12)).toBe('000000000012');
    expect(productCardNumberSortKey(100)).toBe('000000000100');
    expect(productCardNumberSortKey(12) < productCardNumberSortKey(100)).toBe(true);
    // Пустой номер уезжает в конец списка — как у номера РМЗ.
    expect(productCardNumberSortKey(null)).toBe('');
  });
});
