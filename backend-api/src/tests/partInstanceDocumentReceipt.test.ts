import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Гейт проводки складского документа (этап B плана engine-visits-and-part-instances-2026-12):
 * до проводки проверяем дубли серийных номеров в документе и конфликты с уже
 * заведёнными экземплярами. Документ с конфликтом не проводится.
 */

const state = vi.hoisted(() => ({ existing: [] as Array<Record<string, unknown>> }));

vi.mock('../database/db.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(state.existing),
      }),
    }),
  },
}));

import { previewDocumentPartInstanceReceipts } from '../services/partInstanceService.js';

function existing(partial: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'i1',
    nomenclatureId: 'n1',
    serialNumber: 'A-1',
    status: 'in_fund',
    classification: null,
    location: 'repair_fund',
    sourceVisitId: null,
    sourceEngineEntityId: null,
    ...partial,
  };
}

describe('previewDocumentPartInstanceReceipts', () => {
  beforeEach(() => {
    state.existing = [];
  });

  it('чистый документ — конфликтов нет', async () => {
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
      { nomenclatureId: 'n1', serialNumber: 'B-2', location: 'repair_fund' },
    ]);
    expect(res).toEqual({ ok: true, conflicts: [] });
  });

  it('номер указан в документе дважды — конфликт', async () => {
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
      { nomenclatureId: 'n1', serialNumber: 'a-1', location: 'repair_fund' },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]?.serialNumber).toBe('a-1');
    expect(res.conflicts[0]?.reason).toContain('дважды');
  });

  it('экземпляр уже установлен — приход в ремфонд конфликтует', async () => {
    state.existing = [existing({ status: 'installed', location: 'repair_fund' })];
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]?.serialNumber).toBe('A-1');
  });

  it('экземпляр на другом складе переезжает, а не конфликтует', async () => {
    state.existing = [existing({ status: 'in_stock', location: 'workshop_1' })];
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
    ]);
    expect(res).toEqual({ ok: true, conflicts: [] });
  });

  it('тот же номер у другой номенклатуры — не конфликт', async () => {
    state.existing = [existing({ status: 'scrapped', nomenclatureId: 'n2', serialNumber: 'A-1' })];
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: 'n1', serialNumber: 'A-1', location: 'repair_fund' },
    ]);
    expect(res).toEqual({ ok: true, conflicts: [] });
  });

  it('строки без номенклатуры или номера игнорируются', async () => {
    const res = await previewDocumentPartInstanceReceipts([
      { nomenclatureId: '', serialNumber: 'A-1', location: 'repair_fund' },
      { nomenclatureId: 'n1', serialNumber: '   ', location: 'repair_fund' },
    ]);
    expect(res).toEqual({ ok: true, conflicts: [] });
  });
});
