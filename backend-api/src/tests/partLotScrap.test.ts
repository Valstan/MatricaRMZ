import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Недоговорное списание брака/утиля партии (T13, решение владельца 25.12.2026):
 * этап списания выбирает оператор, партия указывается в строке документа.
 * Здесь проверяем серверную проверку без живой базы: количество берётся с
 * выбранного этапа, чужую номенклатуру и терминальные этапы списать нельзя.
 */

const selectQueue: any[] = [];
const inserted: Array<{ table: unknown; values: unknown }> = [];

vi.mock('../database/db.js', () => {
  const makeChain = () => {
    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      for: vi.fn(() => chain),
      then: (resolve: (v: any) => any, reject?: (e: any) => any) =>
        Promise.resolve(selectQueue.length > 0 ? selectQueue.shift() : []).then(resolve, reject),
    };
    return chain;
  };
  const db: any = {
    select: vi.fn(() => makeChain()),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => ({})) })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: unknown) => {
        inserted.push({ table, values });
        return {};
      }),
    })),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db)),
  };
  return { db };
});

import { applyPartLotScrapsFromDocument, previewPartLotScraps } from '../services/partLotService.js';

const LOT_ID = '11111111-1111-1111-1111-111111111111';
const NOM_ID = '22222222-2222-2222-2222-222222222222';
const DOC_ID = '33333333-3333-3333-3333-333333333333';
const actor = { id: 'u1', username: 'tester', role: 'admin' };

function lotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LOT_ID,
    lotNo: 'П-000001',
    contractId: null,
    contractSection: null,
    nomenclatureId: NOM_ID,
    plannedQty: 24,
    note: null,
    createdBy: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...overrides,
  };
}

function movementRows() {
  return [
    { lotId: LOT_ID, qty: 24, fromState: null, toState: 'incoming' },
    { lotId: LOT_ID, qty: 7, fromState: 'incoming', toState: 'in_repair' },
    { lotId: LOT_ID, qty: 5, fromState: 'incoming', toState: 'ready' },
  ];
}

function queuePreview(lot: Record<string, unknown> | null = lotRow(), movements = movementRows()) {
  selectQueue.push(lot ? [lot] : [], movements);
}

beforeEach(() => {
  selectQueue.length = 0;
  inserted.length = 0;
  vi.clearAllMocks();
});

describe('partLots: списание брака складским документом', () => {
  it('списывает выбранный этап партии', async () => {
    queuePreview();
    const result = await previewPartLotScraps({
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: NOM_ID, qty: 7 }],
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.checked).toBe(1);
  });

  it('не даёт списать больше, чем есть на выбранном этапе', async () => {
    queuePreview();
    const result = await previewPartLotScraps({
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: NOM_ID, qty: 8 }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('есть 7');
  });

  it('не даёт списать партию с чужой номенклатурой', async () => {
    queuePreview();
    const result = await previewPartLotScraps({
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: 'other-nomenclature', qty: 1 }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('другая номенклатура');
  });

  it('не даёт списать из терминального этапа', async () => {
    queuePreview();
    const result = await previewPartLotScraps({
      lines: [{ lotId: LOT_ID, fromState: 'shipped', nomenclatureId: NOM_ID, qty: 1 }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('только с этапа на заводе');
  });

  it('сообщает, когда партии нет', async () => {
    queuePreview(null);
    const result = await previewPartLotScraps({
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: NOM_ID, qty: 1 }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('Партия не найдена');
  });

  it('записывает движение scrap и повторно не удваивает', async () => {
    selectQueue.push([lotRow()], [], movementRows());
    const first = await applyPartLotScrapsFromDocument({
      sourceDocumentId: DOC_ID,
      documentRef: 'АКТ-1',
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: NOM_ID, qty: 3 }],
      actor,
    });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.moved).toBe(1);
    const movement = inserted.at(-1)?.values as Record<string, unknown>;
    expect(movement.movementType).toBe('scrap');
    expect(movement.fromState).toBe('in_repair');
    expect(movement.toState).toBe('scrapped');
    expect(movement.qty).toBe(3);

    inserted.length = 0;
    selectQueue.push([lotRow()], [{ id: 'existing-movement' }]);
    const second = await applyPartLotScrapsFromDocument({
      sourceDocumentId: DOC_ID,
      documentRef: 'АКТ-1',
      lines: [{ lotId: LOT_ID, fromState: 'in_repair', nomenclatureId: NOM_ID, qty: 3 }],
      actor,
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.skipped).toBe(1);
    expect(inserted).toHaveLength(0);
  });

  it('складывает строки одного этапа в одно движение', async () => {
    selectQueue.push([lotRow()], [], movementRows());
    const result = await applyPartLotScrapsFromDocument({
      sourceDocumentId: DOC_ID,
      documentRef: 'АКТ-2',
      lines: [
        { lotId: LOT_ID, fromState: 'ready', nomenclatureId: NOM_ID, qty: 2 },
        { lotId: LOT_ID, fromState: 'ready', nomenclatureId: NOM_ID, qty: 1 },
      ],
      actor,
    });
    expect(result.ok).toBe(true);
    const movements = inserted.map((row) => row.values as Record<string, unknown>);
    expect(movements).toHaveLength(1);
    expect(movements[0]?.qty).toBe(3);
  });
});
