import { describe, expect, it } from 'vitest';

import {
  valentinkiDayMonthLabel,
  valentinkiHolidayDescription,
  valentinkiHolidayShifts,
  valentinkiHolidayTitle,
  valentinkiIsHoliday,
  valentinkiIsOffDay,
  valentinkiIsWeekendColumn,
  valentinkiMonthName,
  valentinkiMonthWeeks,
  valentinkiNeighborMonth,
  valentinkiPeriodLabel,
  valentinkiPeriodMonths,
  valentinkiShiftedFrom,
  valentinkiViewDescription,
} from './valentinkiCalendar.js';

describe('календарь «Валентинок»: месяцы по падежам', () => {
  it('виджет пишет «25 декабря», а не «25 декабрь»', () => {
    expect(valentinkiDayMonthLabel(new Date(2026, 11, 25))).toBe('25 декабря');
    expect(valentinkiDayMonthLabel(new Date(2026, 0, 1))).toBe('1 января');
  });

  it('названия месяцев: именительный и родительный падеж', () => {
    expect(valentinkiMonthName(12)).toBe('Декабрь');
    expect(valentinkiMonthName(12, true)).toBe('декабря');
    expect(valentinkiMonthName(3, true)).toBe('марта');
    expect(valentinkiMonthName(13)).toBe('');
  });
});

describe('календарь «Валентинок»: праздники и переносы', () => {
  it('праздники РФ: 1–8 января, 23 февраля, 8 марта, 1 и 9 мая, 12 июня, 4 ноября', () => {
    for (let d = 1; d <= 8; d += 1) expect(valentinkiIsHoliday(1, d)).toBe(true);
    for (const [m, d] of [
      [2, 23],
      [3, 8],
      [5, 1],
      [5, 9],
      [6, 12],
      [11, 4],
    ] as const) {
      expect(valentinkiIsHoliday(m, d)).toBe(true);
      expect(valentinkiHolidayTitle(m, d)).not.toBeNull();
      expect(valentinkiHolidayDescription(m, d)).not.toBeNull();
    }
    expect(valentinkiIsHoliday(12, 25)).toBe(false);
  });

  it('перенос с субботы/воскресенья на понедельник: 2026 — 8 марта → 9 марта, 9 мая → 11 мая', () => {
    expect(valentinkiShiftedFrom(2026, 3, 9)).toEqual({ year: 2026, month: 3, day: 8 });
    expect(valentinkiShiftedFrom(2026, 5, 11)).toEqual({ year: 2026, month: 5, day: 9 });
    expect(valentinkiShiftedFrom(2026, 3, 10)).toBeNull();
  });

  it('праздник в рабочий день — праздник; праздник на выходном — выходной', () => {
    // 8 марта 2026 — воскресенье; 9 марта — перенесённый выходной.
    expect(valentinkiIsOffDay(2026, 3, 8, false)).toBe(true);
    expect(valentinkiIsOffDay(2026, 3, 9, false)).toBe(true);
    // 23 февраля 2026 — понедельник, рабочий по календарю? Праздник, значит выходной.
    expect(valentinkiIsOffDay(2026, 2, 23, false)).toBe(true);
  });
});

describe('календарь «Валентинок»: пятидневка и шестидневка', () => {
  it('суббота: выходной в пятидневке, рабочий в шестидневке', () => {
    // 26 декабря 2026 — суббота, не праздник.
    expect(valentinkiIsOffDay(2026, 12, 26, false)).toBe(true);
    expect(valentinkiIsOffDay(2026, 12, 26, true)).toBe(false);
    expect(valentinkiIsWeekendColumn(5, false)).toBe(true);
    expect(valentinkiIsWeekendColumn(5, true)).toBe(false);
  });

  it('воскресенье — выходной в обоих режимах', () => {
    expect(valentinkiIsOffDay(2026, 12, 27, false)).toBe(true);
    expect(valentinkiIsOffDay(2026, 12, 27, true)).toBe(true);
    expect(valentinkiIsWeekendColumn(6, true)).toBe(true);
  });
});

describe('календарь «Валентинок»: сетка и навигация', () => {
  it('декабрь 2026: 31 день, начинается со вторника (неделя с понедельника)', () => {
    const weeks = valentinkiMonthWeeks(2026, 12, false);
    expect(weeks).toHaveLength(6);
    expect(weeks[0]![0]!.day).toBeNull();
    expect(weeks[0]![1]!.day).toBe(1);
    expect(weeks[4]![3]!.day).toBe(31);
    const cells = weeks.flat().filter((cell) => cell.day != null);
    expect(cells).toHaveLength(31);
  });

  it('соседние месяцы называют год, если он меняется', () => {
    expect(valentinkiNeighborMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1, label: 'Январь 2027' });
    expect(valentinkiNeighborMonth(2026, 12, -1)).toEqual({ year: 2026, month: 11, label: 'Ноябрь' });
  });

  it('подписи периодов годового вида: год, полугодие, квартал', () => {
    expect(valentinkiPeriodLabel(2026, 'year', 0, -1)).toBe('‹ 2025');
    expect(valentinkiPeriodLabel(2026, 'year', 0, 1)).toBe('2027 ›');
    expect(valentinkiPeriodLabel(2026, 'half', 0, -1)).toBe('‹ II полугодие 2025');
    expect(valentinkiPeriodLabel(2026, 'half', 1, 1)).toBe('I полугодие 2027 ›');
    expect(valentinkiPeriodLabel(2026, 'quarter', 0, -1)).toBe('‹ 4 квартал 2025');
    expect(valentinkiPeriodLabel(2026, 'quarter', 1, 1)).toBe('3 квартал 2026 ›');
  });

  it('периоды и описание вида', () => {
    expect(valentinkiPeriodMonths(2026, 'half', 1).map((m) => m.month)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(valentinkiPeriodMonths(2026, 'quarter', 0).map((m) => m.month)).toEqual([1, 2, 3]);
    expect(valentinkiViewDescription(2026, 12, false, 'year', 0)).toBe('Декабрь 2026');
    expect(valentinkiViewDescription(2026, 12, true, 'half', 1)).toBe('2026 год, II полугодие');
    expect(valentinkiViewDescription(2026, 12, true, 'quarter', 1)).toBe('2026 год, 2 квартал');
  });

  it('переносы считаются один раз на год и не дублируются', () => {
    const shifts = valentinkiHolidayShifts(2026);
    expect(shifts.get('2026-03-09')).toEqual({ year: 2026, month: 3, day: 8 });
    expect(shifts.get('2026-05-11')).toEqual({ year: 2026, month: 5, day: 9 });
    expect(shifts.size).toBe(2);
  });
});
