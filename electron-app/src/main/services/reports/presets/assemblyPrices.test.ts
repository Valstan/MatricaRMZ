import { describe, expect, it } from 'vitest';

import { buildIncomingPriceIndex, priceAtDate } from './assemblyPrices.js';

const NOM = 'n1';

function priceRow(overrides: Record<string, unknown> = {}) {
  return {
    nomenclatureId: NOM,
    price: 100,
    payloadJson: null,
    docDate: 1_000,
    createdAt: 1_000,
    lineNo: 1,
    ...overrides,
  };
}

describe('assembly reports: цена приходной строки на дату события', () => {
  it('берёт последнюю приходную строку не позже события', () => {
    const index = buildIncomingPriceIndex([
      priceRow({ price: 100, docDate: 1_000 }),
      priceRow({ price: 120, docDate: 2_000 }),
      priceRow({ price: 130, docDate: 3_000 }),
    ]);
    expect(priceAtDate(index, NOM, null, 2_500)).toBe(120);
    expect(priceAtDate(index, NOM, null, 3_500)).toBe(130);
    expect(priceAtDate(index, NOM, null, 500)).toBeNull();
  });

  it('для номерного экземпляра предпочитает строку со своим серийным номером', () => {
    const index = buildIncomingPriceIndex([
      priceRow({ price: 100, docDate: 1_000, payloadJson: JSON.stringify({ serialNumbers: ['A-1'] }) }),
      priceRow({ price: 120, docDate: 2_000 }),
      priceRow({ price: 130, docDate: 3_000, payloadJson: JSON.stringify({ serialNumbers: ['B-2'] }) }),
    ]);
    expect(priceAtDate(index, NOM, 'A-1', 3_500)).toBe(100);
    expect(priceAtDate(index, NOM, 'B-2', 3_500)).toBe(130);
    // Чужой номер — откат к последней приходной строке номенклатуры.
    expect(priceAtDate(index, NOM, 'C-3', 3_500)).toBe(130);
  });

  it('нет цены у последней строки — пусто, без отката на старую цену', () => {
    const index = buildIncomingPriceIndex([
      priceRow({ price: 100, docDate: 1_000 }),
      priceRow({ price: null, docDate: 2_000 }),
    ]);
    expect(priceAtDate(index, NOM, null, 2_500)).toBeNull();
  });

  it('цена из payload.cost, если колонка price пуста', () => {
    const index = buildIncomingPriceIndex([
      priceRow({ price: null, payloadJson: JSON.stringify({ cost: '55.5' }), docDate: 1_000 }),
    ]);
    expect(priceAtDate(index, NOM, null, 1_500)).toBe(55.5);
  });

  it('номенклатура из payload, если колонка nomenclature_id пуста', () => {
    const index = buildIncomingPriceIndex([
      priceRow({ nomenclatureId: null, price: 77, payloadJson: JSON.stringify({ nomenclatureId: NOM }), docDate: 1_000 }),
    ]);
    expect(priceAtDate(index, NOM, null, 1_500)).toBe(77);
  });

  it('незнакомая номенклатура и нулевая дата — пусто', () => {
    const index = buildIncomingPriceIndex([priceRow()]);
    expect(priceAtDate(index, 'other', null, 2_000)).toBeNull();
    expect(priceAtDate(index, NOM, null, 0)).toBeNull();
  });
});
