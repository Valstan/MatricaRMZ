import { describe, expect, it } from 'vitest';

import {
  buildScrapReturnOutcome,
  collectScrapPositions,
  scrapBalancesFromStockRows,
} from './scrapReturnToFund.js';
import { BRAND_ROW_PART_ID_KEY, ROW_PART_ID_KEY } from './repairChecklistRows.js';

/**
 * Разбор ответа движения «утиль → ремонтный фонд» (промт КАРМАНА #483).
 *
 * Пункты промта, которые держит этот файл:
 *  3) частичное исполнение — видно, что легло, а что нет, и почему;
 *  4) повтор той же команды не двоит движение — приходит как «без изменений».
 */

const GILZA = { partId: 'nom-1', partLabel: 'Гильза', qty: 2 };
const PORSHEN = { partId: 'nom-2', partLabel: 'Поршень', qty: 1 };

describe('collectScrapPositions: детали утиля из строк акта', () => {
  it('берёт строки с утилем и id детали', () => {
    const positions = collectScrapPositions([
      { part_name: 'Гильза', scrap_qty: 2, [BRAND_ROW_PART_ID_KEY]: 'nom-1' },
      { part_name: 'Поршень', scrap_qty: 0, [BRAND_ROW_PART_ID_KEY]: 'nom-2' },
      { part_name: 'Болт', scrap_qty: 1 },
    ]);
    expect(positions).toEqual([{ partId: 'nom-1', partLabel: 'Гильза', qty: 2 }]);
  });

  it('строка, выбранная вручную, тоже годится (id в __part_id)', () => {
    const positions = collectScrapPositions([{ part_name: 'Болт', scrap_qty: 1, [ROW_PART_ID_KEY]: 'nom-9' }]);
    expect(positions).toEqual([{ partId: 'nom-9', partLabel: 'Болт', qty: 1 }]);
  });

  it('одна деталь в двух строках — одна позиция (сервер тоже сворачивает по номенклатуре)', () => {
    const positions = collectScrapPositions([
      { part_name: 'Гильза', scrap_qty: 1, [BRAND_ROW_PART_ID_KEY]: 'nom-1' },
      { part_name: 'Гильза', scrap_qty: 2, [ROW_PART_ID_KEY]: 'nom-1' },
    ]);
    expect(positions).toHaveLength(1);
    expect(positions[0]?.qty).toBe(3);
  });
});

describe('scrapBalancesFromStockRows: остатки локации «утиль»', () => {
  it('остаток по номенклатуре и без отрицательных значений', () => {
    expect(scrapBalancesFromStockRows([{ nomenclatureId: 'nom-1', qty: 3 }, { nomenclatureId: 'nom-2', qty: -2 }])).toEqual({
      'nom-1': 3,
      'nom-2': 0,
    });
  });
});

describe('(а) успех: деталь ушла из утиля в фонд', () => {
  it('все позиции перемещены — склад изменился, след виден', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA, PORSHEN],
      response: { ok: true, posted: 2, movedQty: 3, nomenclatureCount: 2, unchanged: false, documentId: 'doc-77' },
      balancesBefore: { 'nom-1': 2, 'nom-2': 1 },
      balancesAfter: { 'nom-1': 0, 'nom-2': 0 },
    });
    expect(outcome.kind).toBe('moved');
    expect(outcome.stockChanged).toBe(true);
    expect(outcome.movedPositions).toBe(2);
    expect(outcome.movedQty).toBe(3);
    expect(outcome.documentId).toBe('doc-77');
    expect(outcome.rows.map((r) => r.state)).toEqual(['moved', 'moved']);
    expect(outcome.rows.every((r) => r.reason === '')).toBe(true);
  });
});

describe('(б) отказ сервера: склад не изменился, причина видна', () => {
  it('причина сервера доходит до оператора, ни одна позиция не «перемещена»', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA],
      response: { ok: false, error: 'В локации «утиль» не хватает деталей: Гильза (в утиле 0, просят 2)' },
      balancesBefore: { 'nom-1': 0 },
      balancesAfter: { 'nom-1': 0 },
    });
    expect(outcome.kind).toBe('refused');
    expect(outcome.stockChanged).toBe(false);
    expect(outcome.movedQty).toBe(0);
    expect(outcome.serverError).toContain('не хватает деталей');
    expect(outcome.rows[0]?.state).toBe('not_moved');
    expect(outcome.rows[0]?.reason).toContain('Сервер отказал');
    expect(outcome.rows[0]?.reason).toContain('не хватает деталей');
  });
});

describe('(в) частичное исполнение: видно, что легло, а что нет, и почему', () => {
  it('позиция без остатка в утиле видна своей причиной, лежавшая — помечена', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA, PORSHEN],
      response: { ok: true, posted: 1, movedQty: 1, nomenclatureCount: 2, unchanged: false, documentId: 'doc-78' },
      balancesBefore: { 'nom-1': 0, 'nom-2': 1 },
      balancesAfter: { 'nom-1': 0, 'nom-2': 0 },
    });
    expect(outcome.kind).toBe('partial');
    expect(outcome.stockChanged).toBe(true);
    expect(outcome.movedPositions).toBe(1);
    expect(outcome.movedQty).toBe(1);
    const gilza = outcome.rows.find((r) => r.partId === 'nom-1');
    const porshen = outcome.rows.find((r) => r.partId === 'nom-2');
    expect(gilza?.state).toBe('not_moved');
    expect(gilza?.reason).toContain('не хватает остатка');
    expect(gilza?.reason).toContain('В утиле было 0');
    expect(porshen?.state).toBe('moved');
  });

  it('позиция, которую сервер не взял (лимит по двигателю), видна как не перемещённая', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA, PORSHEN],
      response: { ok: true, posted: 1, movedQty: 1, nomenclatureCount: 2, unchanged: false },
      balancesBefore: { 'nom-1': 3, 'nom-2': 1 },
      balancesAfter: { 'nom-1': 3, 'nom-2': 0 },
    });
    expect(outcome.kind).toBe('partial');
    const gilza = outcome.rows.find((r) => r.partId === 'nom-1');
    expect(gilza?.state).toBe('not_moved');
    expect(gilza?.reason).toContain('остаток по ней не изменился');
  });

  it('позиция, которую сервер пропустил из-за номенклатуры, видна своей причиной', () => {
    // Номенклатуры, которой нет, нет и в остатках утиля — поэтому причина от сервера
    // («номенклатура не найдена») важнее клиентского наблюдения «в утиле было 0».
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA],
      response: { ok: true, posted: 0, movedQty: 0, nomenclatureCount: 0, unchanged: false, skippedNoNom: 1 },
      balancesBefore: {},
      balancesAfter: {},
    });
    expect(outcome.rows[0]?.state).toBe('not_moved');
    expect(outcome.rows[0]?.reason).toContain('номенклатура не найдена');
    expect(outcome.skippedNoNom).toBe(1);
  });
});

describe('(г) повтор той же команды: движение не двоится', () => {
  it('сервер ответил «без изменений» — склад не изменился, видно и это', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA],
      response: { ok: true, posted: 0, movedQty: 0, nomenclatureCount: 1, unchanged: true, documentId: null },
      balancesBefore: { 'nom-1': 0 },
      balancesAfter: { 'nom-1': 0 },
    });
    expect(outcome.kind).toBe('unchanged');
    expect(outcome.stockChanged).toBe(false);
    expect(outcome.movedQty).toBe(0);
    expect(outcome.rows[0]?.state).toBe('not_moved');
    expect(outcome.rows[0]?.reason).toContain('Повтор без изменений');
  });
});

describe('правдивость разбора: остатки не нашлись — выдумки нет', () => {
  it('без остатков утиля позиция не помечается перемещённой «на глаз»', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA, PORSHEN],
      response: { ok: true, posted: 1, movedQty: 1, nomenclatureCount: 2, unchanged: false },
    });
    expect(outcome.kind).toBe('partial');
    expect(outcome.movedQty).toBe(0);
    expect(outcome.warnings.join(' ')).toContain('Остатки утиля прочитать не удалось');
  });

  it('разошлись чтение остатков и ответ сервера — об этом сказано вслух', () => {
    const outcome = buildScrapReturnOutcome({
      requested: [GILZA],
      response: { ok: true, posted: 1, movedQty: 2, nomenclatureCount: 1, unchanged: false },
      balancesBefore: { 'nom-1': 2 },
      balancesAfter: { 'nom-1': 2 },
    });
    expect(outcome.warnings.join(' ')).toContain('не показало уменьшения');
  });
});
