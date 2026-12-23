import { describe, expect, it } from 'vitest';

import {
  ENGINE_VISIT_KIND_LABELS,
  engineVisitKindForCard,
  engineVisitKindLabel,
  groupEngineVisitRecords,
  isEngineVisitKind,
  sortEngineVisitRecords,
  splitEngineHistoryByVisitRecords,
  type EngineVisitRecord,
} from './engineVisitRecords.js';

function visit(overrides: Partial<EngineVisitRecord> = {}): EngineVisitRecord {
  return {
    id: 'visit-1',
    engineId: 'engine-1',
    kind: 'main',
    seq: 1,
    engineNumber: 'Е01',
    engineBrand: '1Д12',
    arrivalDate: 1_000,
    shippingDate: null,
    contractId: null,
    customerId: null,
    arrivalInvoice: null,
    shipmentInvoice: null,
    source: 'engine_card',
    createdAt: 1_000,
    updatedAt: 1_000,
    deletedAt: null,
    ...overrides,
  };
}

describe('engineVisitRecords', () => {
  it('знает три вида заезда и подписывает их для оператора', () => {
    expect(isEngineVisitKind('main')).toBe(true);
    expect(isEngineVisitKind('repeat')).toBe(true);
    expect(isEngineVisitKind('reclamation')).toBe(true);
    expect(isEngineVisitKind('archived')).toBe(false);
    expect(ENGINE_VISIT_KIND_LABELS.main).toBe('Обычный заезд');
    expect(engineVisitKindLabel('repeat')).toBe('Повторный заезд');
    expect(engineVisitKindLabel('reclamation')).toBe('Заезд по рекламации');
    expect(engineVisitKindLabel('что-то')).toBe('что-то');
  });

  it('вид заезда-строки карточки: флаг повторного — repeat, иначе main', () => {
    expect(engineVisitKindForCard(true)).toBe('repeat');
    expect(engineVisitKindForCard(false)).toBe('main');
    expect(engineVisitKindForCard(null)).toBe('main');
  });


  it('сортирует заезды по seq, пустую дату прихода — в конец', () => {
    const sorted = sortEngineVisitRecords([
      visit({ id: 'b', seq: 2, arrivalDate: null }),
      visit({ id: 'a', seq: 2, arrivalDate: 500 }),
      visit({ id: 'c', seq: 1, arrivalDate: 900 }),
    ]);
    expect(sorted.map((v) => v.id)).toEqual(['c', 'a', 'b']);
  });

  it('группирует по двигателю, выкидывает удалённые и держит порядок seq', () => {
    const grouped = groupEngineVisitRecords([
      visit({ id: 'r2', engineId: 'e1', seq: 3, kind: 'reclamation' }),
      visit({ id: 'm1', engineId: 'e1', seq: 1 }),
      visit({ id: 'dead', engineId: 'e1', seq: 2, deletedAt: 5 }),
      visit({ id: 'other', engineId: 'e2', seq: 1 }),
    ]);
    expect(grouped.get('e1')?.map((v) => v.id)).toEqual(['m1', 'r2']);
    expect(grouped.get('e2')?.map((v) => v.id)).toEqual(['other']);
    expect(grouped.size).toBe(2);
  });

  it('раздаёт события истории по заездам: последний начавшийся, ранние — в первый', () => {
    const records = [
      visit({ id: 'm', seq: 1, arrivalDate: 100 }),
      visit({ id: 'r1', seq: 2, kind: 'reclamation', arrivalDate: 500 }),
      visit({ id: 'r2', seq: 3, kind: 'reclamation', arrivalDate: 900 }),
    ];
    const items = [{ at: 50, id: 'a' }, { at: 100, id: 'b' }, { at: 499, id: 'c' }, { at: 500, id: 'd' }, { at: 1200, id: 'e' }];
    const split = splitEngineHistoryByVisitRecords(records, items);
    expect(split.get('m')?.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(split.get('r1')?.map((i) => i.id)).toEqual(['d']);
    expect(split.get('r2')?.map((i) => i.id)).toEqual(['e']);
  });

  it('удалённый заезд и заезд без даты прихода не забирают события', () => {
    const records = [
      visit({ id: 'm', seq: 1, arrivalDate: 100 }),
      visit({ id: 'dead', seq: 2, kind: 'reclamation', arrivalDate: 500, deletedAt: 600 }),
      visit({ id: 'undated', seq: 3, kind: 'reclamation', arrivalDate: null }),
    ];
    const split = splitEngineHistoryByVisitRecords(records, [{ at: 700, id: 'x' }]);
    expect(split.get('m')?.map((i) => i.id)).toEqual(['x']);
    expect(split.has('dead')).toBe(false);
    expect(split.has('undated')).toBe(false);
  });
});
