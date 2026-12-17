import { describe, expect, it } from 'vitest';

import {
  PRODUCT_ARRIVAL_STAGE_CODE,
  PRODUCT_SHIPPED_STAGE_CODE,
  PRODUCT_STAGE_CODES,
} from './productItems.js';
import {
  PRODUCT_STAGE_DATE_CODES,
  stageDatesFromStages,
} from './stageDates.js';

/**
 * ДАТЫ ПРИЁМКИ И ОТГРУЗКИ ИЗДЕЛИЯ — ИЗ ЭТАПОВ.
 *
 * Заказ владельца 17.12.2026: «приход на завод и отгрузку… отслеживать их
 * движение на заводе». Движение — это этапы; даты приёмки и отгрузки должны
 * читаться из них одинаково на клиенте и на сервере.
 *
 * Правило: приёмка — ПЕРВОЕ поступление на завод, отгрузка — ПОСЛЕДНЯЯ
 * отгрузка заказчику. Отдельного хранимого флага даты быть не должно: отметка
 * этапа на клиенте офлайн уезжает в журнал, и карточка обязана показать ту же
 * дату, что и журнал.
 *
 * ГРАНИЦА: двигателей этот модуль НЕ касается — у них своё правило дат
 * (`resolveEngineTruthDates`, приоритет рекламации над основным циклом).
 * Второе правило для тех же дат было бы второй правдой.
 */
describe('даты приёмки и отгрузки изделия по этапам', () => {
  it('без этапов — дат нет', () => {
    expect(stageDatesFromStages([], PRODUCT_STAGE_DATE_CODES)).toEqual({
      arrivalDate: null,
      shippingDate: null,
    });
  });

  it('приёмка и отгрузка берутся из своих этапов', () => {
    const stages = [
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: 1_000 },
      { code: 'product_manufacturing', at: 5_000 },
      { code: PRODUCT_SHIPPED_STAGE_CODE, at: 9_000 },
    ];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES)).toEqual({
      arrivalDate: 1_000,
      shippingDate: 9_000,
    });
  });

  it('приёмка — ПЕРВОЕ поступление на завод (изделие может вернуться)', () => {
    const stages = [
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: 1_000 },
      { code: PRODUCT_SHIPPED_STAGE_CODE, at: 2_000 },
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: 3_000 },
    ];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES).arrivalDate).toBe(1_000);
  });

  it('отгрузка — ПОСЛЕДНЯЯ отгрузка заказчику', () => {
    const stages = [
      { code: PRODUCT_SHIPPED_STAGE_CODE, at: 1_000 },
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: 2_000 },
      { code: PRODUCT_SHIPPED_STAGE_CODE, at: 3_000 },
    ];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES).shippingDate).toBe(3_000);
  });

  it('этап без даты и чужая ветка на даты не влияют', () => {
    const stages = [
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: null },
      { code: 'product_scrap', at: 4_000 },
      { code: 'unknown_stage', at: 5_000 },
    ];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES)).toEqual({
      arrivalDate: null,
      shippingDate: null,
    });
  });

  it('приёмка без отгрузки — отгрузки ещё нет', () => {
    const stages = [{ code: PRODUCT_ARRIVAL_STAGE_CODE, at: 1_000 }];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES)).toEqual({
      arrivalDate: 1_000,
      shippingDate: null,
    });
  });

  it('этап двигателя в изделии — чужой код, даты из него не берутся', () => {
    // Линейки двигателя и изделия не пересекаются: общий код означал бы, что
    // изделие попадёт в отчёт по двигателям (отчёт читает журнал по коду
    // операции без проверки типа карточки).
    const stages = [
      { code: 'arrival', at: 1_000 },
      { code: PRODUCT_ARRIVAL_STAGE_CODE, at: 2_000 },
    ];
    expect(stageDatesFromStages(stages, PRODUCT_STAGE_DATE_CODES)).toEqual({
      arrivalDate: 2_000,
      shippingDate: null,
    });
  });
});

/**
 * Коды этапов в правиле дат берутся ИЗ ДОМЕНА — и значит, переименование
 * этапа должно ломать даты громко, а не молча.
 */
describe('коды этапов в правиле дат — из линейки, а не строкой', () => {
  it('коды линейки изделия есть в её справочнике', () => {
    for (const code of PRODUCT_STAGE_DATE_CODES.arrival) {
      expect(PRODUCT_STAGE_CODES).toContain(code);
    }
    for (const code of PRODUCT_STAGE_DATE_CODES.shipped) {
      expect(PRODUCT_STAGE_CODES).toContain(code);
    }
  });

  it('линейка изделия не пересекается с линейкой двигателя', () => {
    // Коды двигателя — в своём справочнике (`repairStages.ts`); ни один из них
    // не должен попасть в правило дат изделия.
    const engineStageCodes = ['arrival', 'arrival_reclamation', 'shipped', 'shipped_reclamation'];
    for (const code of PRODUCT_STAGE_DATE_CODES.arrival.concat(PRODUCT_STAGE_DATE_CODES.shipped)) {
      expect(engineStageCodes).not.toContain(code);
    }
  });
});
