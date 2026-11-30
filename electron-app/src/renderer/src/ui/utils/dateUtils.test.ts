import { describe, expect, it } from 'vitest';

import { fromInputDateValue, parseIsoDateToMs, toInputDateValue } from './dateUtils.js';
import { fromInputDate as partEavFromInputDate, toInputDate as partEavToInputDate } from './partEav.js';

// «До»: локальные копии хелперов, которые жили в карточках слоя интерфейса. Сверка с
// ними — доказательство, что перенос в общий модуль не поменял внешнее поведение.
// Копии различались только guard'ами, поэтому наборов пять.

/** Полночь по местному времени; при невалидной дате — null. */
function oldFromInputDate(v: string): number | null {
  if (!v) return null;
  const [y, m, d] = v.split('-').map((x) => Number(x));
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** То же, но при невалидной дате отдаёт NaN (было в карточках СИЗ и в нарядах). */
function oldFromInputDateNaN(v: string): number | null {
  if (!v) return null;
  const [y, m, d] = v.split('-').map((x) => Number(x));
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

/** Метка 0 и «не число» — пустое поле. */
function oldToInputDateStrict(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Метка 0 — пустое поле; «не число» — «NaN-NaN-NaN». */
function oldToInputDateLoose(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Без guard'а: метка 0 показывается как 1970-01-01. */
function oldToInputDateNoGuard(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Карточка контракта: метка 0 — это дата 1970-01-01, поле не пустое. */
function oldToInputDateEpochVisible(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** «Нет даты» — и для нулевой, и для отрицательной метки. */
function oldToInputDateNonPositive(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/** Разбор ISO-даты по полдню — как было в двух локальных копиях. */
function oldParseIsoDate(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  const ts = new Date(Number(y), Number(mo) - 1, Number(d), 12, 0, 0, 0).getTime();
  return Number.isFinite(ts) ? ts : null;
}

/** Обычные метки времени — из карточек двигателя, наряда и заявки. */
const REAL_MOMENTS = [
  new Date(2026, 5, 15, 13, 45).getTime(),
  new Date(2026, 0, 1).getTime(),
  new Date(2026, 11, 31, 23, 59, 59).getTime(),
  1_700_000_000_000,
  253_402_300_799_000,
];

describe('разбор даты из поля ввода', () => {
  it('берёт полночь по местному времени — как прежние копии в карточках', () => {
    expect(fromInputDateValue('2026-06-15')).toBe(new Date(2026, 5, 15, 0, 0, 0, 0).getTime());
  });

  it('совпадает с прежней копией на всём наборе входов', () => {
    for (const value of ['', '2026-06-15', '2026-6-5', 'abc', '2026-13-40', '2026-00-10', ' 2026-06-15 ']) {
      expect(fromInputDateValue(value), `вход «${value}»`).toBe(oldFromInputDate(value));
    }
  });

  it('пустое и неразобранное значение — null, а не NaN', () => {
    expect(fromInputDateValue('')).toBeNull();
    expect(fromInputDateValue('abc')).toBeNull();
    expect(fromInputDateValue('2026-00-10')).toBeNull();
    // Прежние копии карточек СИЗ и наряда отдавали здесь NaN — тип «number | null» врал.
    expect(oldFromInputDateNaN('abc')).toBeNull();
  });

  it('разбор даты из поля ввода и разбор ISO-даты отличаются на 12 часов', () => {
    // Полночь — для записи в атрибуты карточек; полдень — для разбора дат с сервера.
    const midnight = fromInputDateValue('2026-06-15');
    const noon = parseIsoDateToMs('2026-06-15');
    expect(midnight).not.toBeNull();
    expect(noon).not.toBeNull();
    expect((noon as number) - (midnight as number)).toBe(12 * 60 * 60 * 1000);
  });

  it('ISO-разбор совпадает с прежними локальными копиями', () => {
    for (const value of ['', '2026-06-15', '2026-6-5', '15.06.2026', ' 2026-06-15 ']) {
      expect(parseIsoDateToMs(value), `вход «${value}»`).toBe(oldParseIsoDate(value));
    }
  });
});

describe('формат даты для поля ввода', () => {
  it('совпадает со всеми прежними вариантами на обычных метках времени', () => {
    for (const ms of REAL_MOMENTS) {
      expect(toInputDateValue(ms), `метка ${ms}`).toBe(oldToInputDateStrict(ms));
      expect(toInputDateValue(ms), `метка ${ms}`).toBe(oldToInputDateLoose(ms));
      expect(toInputDateValue(ms), `метка ${ms}`).toBe(oldToInputDateNoGuard(ms));
      expect(toInputDateValue(ms), `метка ${ms}`).toBe(oldToInputDateEpochVisible(ms));
      expect(toInputDateValue(ms), `метка ${ms}`).toBe(oldToInputDateNonPositive(ms));
    }
  });

  it('пустое значение — пустая строка', () => {
    expect(toInputDateValue(null)).toBe('');
    expect(toInputDateValue(undefined)).toBe('');
    expect(toInputDateValue(0)).toBe('');
    expect(toInputDateValue(Number.NaN)).toBe('');
  });

  it('дата в поле — в формате «ГГГГ-ММ-ДД»', () => {
    expect(toInputDateValue(new Date(2026, 5, 15, 13, 45).getTime())).toBe('2026-06-15');
    expect(toInputDateValue(new Date(2026, 0, 1).getTime())).toBe('2026-01-01');
  });

  it('отличия от прежних вариантов — только на вырожденных метках', () => {
    // ±Infinity: прежние копии без guard'а писали в поле даты «NaN-NaN-NaN».
    expect(oldToInputDateNoGuard(Number.POSITIVE_INFINITY)).toBe('NaN-NaN-NaN');
    expect(toInputDateValue(Number.POSITIVE_INFINITY)).toBe('');
    // Отрицательные метки (до 1970 года) прежние копии с `ms <= 0` прятали.
    expect(oldToInputDateNonPositive(-1)).toBe('');
    expect(toInputDateValue(-1)).toBe(oldToInputDateLoose(-1));
  });

  it('нулевая метка: карточка контракта показывала дату, общий хелпер — пустое поле', () => {
    // Карточка контракта оставила свой вариант (метка 0 — это 1970-01-01), поэтому
    // здесь важно, что расхождение осталось точечным, а не разошлось по программе.
    expect(oldToInputDateEpochVisible(0)).not.toBe('');
    expect(toInputDateValue(0)).toBe('');
  });
});

describe('публичный API partEav не изменился', () => {
  it('toInputDate/fromInputDate — те же функции, что живут в dateUtils', () => {
    expect(partEavToInputDate).toBe(toInputDateValue);
    expect(partEavFromInputDate).toBe(fromInputDateValue);
  });

  it('PartDetailsPage получает те же значения, что и раньше', () => {
    expect(partEavToInputDate(new Date(2026, 5, 15).getTime())).toBe('2026-06-15');
    expect(partEavToInputDate(null)).toBe('');
    expect(partEavFromInputDate('2026-06-15')).toBe(new Date(2026, 5, 15, 0, 0, 0, 0).getTime());
    expect(partEavFromInputDate('')).toBeNull();
  });
});
