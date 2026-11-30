/**
 * Общие доменные правила даты и времени (промт КАРМАНА #264, полоса 1).
 *
 * Тест закрывает инвариант: поведение ПЕРЕЕХАЛО В ОБЩИЙ МОДУЛЬ, а не изменилось.
 * Каждое правило проверяется по значениям, на которых разъезжались копии:
 * нулевая метка, мусор, строковое число, граница московских суток.
 */
import { describe, expect, it } from 'vitest';

import {
  MSK_TIME_ZONE,
  formatMoscowDay,
  moscowDateText,
  moscowDayKey,
  moscowReportDateTime,
  timestampMs,
  timestampMsLoose,
} from './dateTime.js';

/** 15.09.2026, локальная полночь в MSK = 21:00 UTC 14-го. */
const MSK_15_SEP = Date.UTC(2026, 8, 14, 21, 0, 0);
/** 15.09.2026, 23:30 UTC 14-го — ещё 15-е в Москве. */
const MSK_15_SEP_LATE = Date.UTC(2026, 8, 14, 23, 30, 0);
/** 15.09.2026, 20:30 UTC 14-го — в Москве уже 15-е, а по UTC ещё 14-е. */
const UTC_14_SEP_MSK_15 = Date.UTC(2026, 8, 14, 22, 30, 0);
const UTC_14_SEP_MSK_14 = Date.UTC(2026, 8, 14, 20, 30, 0);

describe('метка времени', () => {
  it('берёт положительное конечное число', () => {
    expect(timestampMs(MSK_15_SEP)).toBe(MSK_15_SEP);
    expect(timestampMs(1)).toBe(1);
  });

  it('ноль, отрицательное и мусор — «даты нет»', () => {
    expect(timestampMs(0)).toBeNull();
    expect(timestampMs(-1)).toBeNull();
    expect(timestampMs(Number.NaN)).toBeNull();
    expect(timestampMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(timestampMs(null)).toBeNull();
    expect(timestampMs(undefined)).toBeNull();
  });

  it('строка-число датой не считается', () => {
    // Раньше девять копий правила различались именно тут: часть принимала
    // «1735689600000» как дату. Строгое правило — не принимает.
    expect(timestampMs('1735689600000')).toBeNull();
    expect(timestampMs('2026-09-15')).toBeNull();
  });

  it('мягкое правило принимает строку-число — поведение рекламаций прежнее', () => {
    expect(timestampMsLoose('1735689600000')).toBe(1735689600000);
    expect(timestampMsLoose(MSK_15_SEP)).toBe(MSK_15_SEP);
    expect(timestampMsLoose(0)).toBeNull();
    expect(timestampMsLoose(null)).toBeNull();
    expect(timestampMsLoose(undefined)).toBeNull();
    expect(timestampMsLoose(Number.NaN)).toBeNull();
  });
});

describe('календарный день по Москве', () => {
  it('считает день по московской зоне, а не по зоне машины', () => {
    expect(moscowDayKey(MSK_15_SEP)).toBe('15.09.2026');
    expect(moscowDayKey(MSK_15_SEP_LATE)).toBe('15.09.2026');
    // 20:30 UTC — в Москве уже 15-е, по UTC ещё 14-е.
    expect(moscowDayKey(UTC_14_SEP_MSK_15)).toBe('15.09.2026');
    expect(moscowDayKey(UTC_14_SEP_MSK_14)).toBe('14.09.2026');
  });

  it('не-числовая метка — пустая строка', () => {
    expect(moscowDayKey(Number.NaN)).toBe('');
    expect(moscowDayKey(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('нулевая метка остаётся датой: 01.01.1970', () => {
    // Гейт дублей этапов сравнивает дни по метке — нулевая метка это метка.
    expect(moscowDayKey(0)).toBe('01.01.1970');
  });

  it('сырой форматтер печатает день без проверок — как раньше в отчёте', () => {
    expect(formatMoscowDay(MSK_15_SEP)).toBe('15.09.2026');
  });
});

describe('дата по Москве для показа', () => {
  it('показывает дату', () => {
    expect(moscowDateText(MSK_15_SEP)).toBe('15.09.2026');
  });

  it('нулевая и отрицательная метка — пусто, а не 1970 год', () => {
    // Нарядный отчёт и колонка отчёта показывали пустоту; общий хелпер обязан вести себя так же.
    expect(moscowDateText(0)).toBe('');
    expect(moscowDateText(-1)).toBe('');
    expect(moscowDateText(Number.NaN)).toBe('');
  });
});

describe('дата-время по Москве для отчёта', () => {
  it('печатает дату-время', () => {
    expect(moscowReportDateTime(MSK_15_SEP)).toContain('15.09.2026');
  });

  it('пустое значение — прочерк', () => {
    expect(moscowReportDateTime(null)).toBe('—');
    expect(moscowReportDateTime(undefined)).toBe('—');
    expect(moscowReportDateTime(0)).toBe('—');
  });
});

describe('зона', () => {
  it('одна на весь домен', () => {
    expect(MSK_TIME_ZONE).toBe('Europe/Moscow');
  });
});
