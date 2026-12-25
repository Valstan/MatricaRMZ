import { describe, expect, it } from 'vitest';

import {
  legacyPartInstanceStatus,
  partInstanceEventLabel,
  partInstanceKey,
  partInstanceLocationLabel,
  partInstanceStatusForLocation,
  partInstanceStatusFromClassification,
  partInstanceStatusLabel,
  parsePartSerialNumbers,
  planPartInstanceCapture,
  planPartInstanceReceipt,
  type PartInstancePrior,
} from './partInstances.js';

describe('partInstances', () => {
  it('ключ экземпляра не зависит от пробелов и регистра номера', () => {
    expect(partInstanceKey(' N1 ', ' ab-12 ')).toBe(partInstanceKey('N1', 'AB-12'));
    expect(partInstanceKey('', 'AB-12')).not.toBe(partInstanceKey('N1', 'AB-12'));
  });

  it('статус из классификации: годна → в ремфонде, утиль/замена → в утиль', () => {
    expect(partInstanceStatusFromClassification('repairable')).toBe('in_fund');
    expect(partInstanceStatusFromClassification('scrap')).toBe('scrapped');
    expect(partInstanceStatusFromClassification('replace')).toBe('scrapped');
    expect(legacyPartInstanceStatus('repaired', 'repairable')).toBe('in_fund');
    expect(legacyPartInstanceStatus('replaced', 'replace')).toBe('scrapped');
  });

  it('подписи статусов и событий — человеческие', () => {
    expect(partInstanceStatusLabel('in_fund')).toBe('в ремфонде');
    expect(partInstanceStatusLabel('in_stock')).toBe('на складе');
    expect(partInstanceStatusLabel('installed')).toBe('установлена');
    expect(partInstanceLocationLabel('repair_fund')).toBe('Ремонтный фонд');
    expect(partInstanceLocationLabel('workshop_1')).toBe('Склад цеха');
    expect(partInstanceStatusForLocation('repair_fund')).toBe('in_fund');
    expect(partInstanceStatusForLocation('workshop_1')).toBe('in_stock');
    expect(partInstanceEventLabel('receipt')).toBe('приход');
    expect(partInstanceEventLabel('lot_link')).toBe('привязка к партии');
    expect(partInstanceEventLabel('lot_unlink')).toBe('отвязка от партии');
    expect(partInstanceEventLabel('unknown')).toBe('unknown');
  });

  it('серийные номера разбираются из строки и массива без дублей', () => {
    expect(parsePartSerialNumbers('A-1, b-2\nA-1;  ')).toEqual(['A-1', 'b-2']);
    expect(parsePartSerialNumbers([' A-1 ', '', 'a-1'])).toEqual(['A-1']);
    expect(parsePartSerialNumbers(null)).toEqual([]);
  });

  it('захват: новый → создать, повтор → no-op, смена классификации → update', () => {
    const key = partInstanceKey('n1', 'A-1');
    const existing = new Map<string, PartInstancePrior>([
      [key, { id: 'i1', status: 'in_fund', classification: 'repairable', location: 'repair_fund', sourceVisitId: 'v1', sourceEngineEntityId: 'e1' }],
    ]);
    const incoming = [
      { nomenclatureId: 'n1', serialNumber: ' a-1 ', classification: 'repairable', sourceVisitId: 'v2' },
      { nomenclatureId: 'n1', serialNumber: 'A-1', classification: 'repairable', sourceVisitId: 'v2' },
      { nomenclatureId: 'n2', serialNumber: 'B-2', classification: 'repairable', sourceVisitId: 'v2' },
    ];
    const plan = planPartInstanceCapture(existing, incoming);
    expect(plan.items.map((i) => i.action)).toEqual(['noop', 'create']);
    expect(plan.noop).toBe(1);
    expect(plan.create).toBe(1);

    const changed = planPartInstanceCapture(existing, [
      { nomenclatureId: 'n1', serialNumber: 'A-1', classification: 'scrap', sourceVisitId: 'v2' },
    ]);
    expect(changed.items[0]?.action).toBe('update');
    expect(changed.update).toBe(1);
  });

  it('захват пропускает записи без номенклатуры или номера', () => {
    const plan = planPartInstanceCapture(new Map(), [
      { nomenclatureId: '', serialNumber: 'A-1', classification: 'repairable' },
      { nomenclatureId: 'n1', serialNumber: '  ', classification: 'repairable' },
    ]);
    expect(plan.items).toEqual([]);
  });

  it('приход: новый → создать, уже в ремфонде → no-op (идемпотентно)', () => {
    const key = partInstanceKey('n1', 'A-1');
    const existing = new Map<string, PartInstancePrior>([
      [key, { id: 'i1', status: 'in_fund', classification: null, location: 'repair_fund', sourceVisitId: null, sourceEngineEntityId: null }],
    ]);
    const plan = planPartInstanceReceipt(existing, [
      { nomenclatureId: 'n1', serialNumber: 'A-1' },
      { nomenclatureId: 'n1', serialNumber: 'A-1' },
      { nomenclatureId: 'n2', serialNumber: 'B-2' },
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(['noop', 'create']);
    expect(plan.noop).toBe(1);
    expect(plan.create).toBe(1);
  });

  it('приход: уже установленный/утилизированный экземпляр — конфликт', () => {
    const existing = new Map<string, PartInstancePrior>([
      [partInstanceKey('n1', 'A-1'), { id: 'i1', status: 'installed', classification: null, location: 'engine', sourceVisitId: null, sourceEngineEntityId: null }],
      [partInstanceKey('n1', 'B-2'), { id: 'i2', status: 'scrapped', classification: 'scrap', location: 'scrap', sourceVisitId: null, sourceEngineEntityId: null }],
    ]);
    const plan = planPartInstanceReceipt(existing, [
      { nomenclatureId: 'n1', serialNumber: 'A-1' },
      { nomenclatureId: 'n1', serialNumber: 'B-2' },
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(['conflict', 'conflict']);
    expect(plan.conflict).toBe(2);
  });

  it('приход: экземпляр на другом складе переезжает в ремфонд, а не конфликтует', () => {
    const key = partInstanceKey('n1', 'A-1');
    const existing = new Map<string, PartInstancePrior>([
      [key, { id: 'i1', status: 'in_stock', classification: null, location: 'workshop_1', sourceVisitId: null, sourceEngineEntityId: null }],
    ]);
    const plan = planPartInstanceReceipt(existing, [
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
    ]);
    expect(plan.items[0]?.action).toBe('update');
    expect(plan.update).toBe(1);

    const same = planPartInstanceReceipt(existing, [
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'workshop_1' },
    ]);
    expect(same.items[0]?.action).toBe('noop');
  });
});
