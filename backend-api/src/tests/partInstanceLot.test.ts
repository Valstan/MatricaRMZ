import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Номерной экземпляр внутри партии (решение владельца 25.12.2026):
 * экземпляр — ярлык, количество ведёт партия. Проверяем серверные двери без
 * живой БД: ручную привязку/отвязку, проверку номенклатуры и автопривязку
 * прихода по договору.
 */

const selectQueue: any[] = [];
const updates: Array<{ table: unknown; values: Record<string, unknown> }> = [];
const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];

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
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: Record<string, unknown>) => ({
        where: vi.fn(async () => {
          updates.push({ table, values });
          return {};
        }),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: Record<string, unknown>) => {
        inserts.push({ table, values });
        return {};
      }),
    })),
  };
  return { db };
});

import { erpPartInstanceEvents, erpPartInstances } from '../database/schema.js';
import { linkPartInstancesToLots, setPartInstanceLot } from '../services/partInstanceService.js';

const INSTANCE_ID = '11111111-1111-1111-1111-111111111111';
const NOM_ID = '22222222-2222-2222-2222-222222222222';
const OTHER_NOM_ID = '33333333-3333-3333-3333-333333333333';
const LOT_ID = '44444444-4444-4444-4444-444444444444';
const OTHER_LOT_ID = '55555555-5555-5555-5555-555555555555';
const actor = { id: 'u1', username: 'tester', role: 'admin' };

function instanceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: INSTANCE_ID,
    nomenclatureId: NOM_ID,
    serialNumber: 'SN-1',
    lotId: null,
    classification: null,
    status: 'in_fund',
    location: 'repair_fund',
    sourceVisitId: null,
    sourceEngineEntityId: null,
    deletedAt: null,
    ...overrides,
  };
}

function lotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LOT_ID,
    lotNo: 'П-000001',
    nomenclatureId: NOM_ID,
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  selectQueue.length = 0;
  updates.length = 0;
  inserts.length = 0;
  vi.clearAllMocks();
});

describe('partInstances: привязка к партии', () => {
  it('привязывает экземпляр к партии своей номенклатуры и пишет событие', async () => {
    selectQueue.push([instanceRow()], [lotRow()]);
    const result = await setPartInstanceLot({ instanceId: INSTANCE_ID, lotId: LOT_ID, actor });
    expect(result.ok).toBe(true);
    expect(updates.at(-1)?.table).toBe(erpPartInstances);
    expect(updates.at(-1)?.values.lotId).toBe(LOT_ID);
    expect(inserts.at(-1)?.table).toBe(erpPartInstanceEvents);
    expect(inserts.at(-1)?.values.eventType).toBe('lot_link');
  });

  it('не даёт привязать к партии чужой номенклатуры', async () => {
    selectQueue.push([instanceRow()], [lotRow({ nomenclatureId: OTHER_NOM_ID })]);
    const result = await setPartInstanceLot({ instanceId: INSTANCE_ID, lotId: LOT_ID, actor });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('другой номенклатуры');
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });

  it('отвязывает экземпляр от партии и пишет событие', async () => {
    selectQueue.push([instanceRow({ lotId: LOT_ID })]);
    const result = await setPartInstanceLot({ instanceId: INSTANCE_ID, lotId: null, actor });
    expect(result.ok).toBe(true);
    expect(updates.at(-1)?.values.lotId).toBeNull();
    expect(inserts.at(-1)?.values.eventType).toBe('lot_unlink');
  });

  it('та же партия — no-op без события', async () => {
    selectQueue.push([instanceRow({ lotId: LOT_ID })], [lotRow()]);
    const result = await setPartInstanceLot({ instanceId: INSTANCE_ID, lotId: LOT_ID, actor });
    expect(result.ok).toBe(true);
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });

  it('автопривязка ставит ярлык только тем, кто ещё не в этой партии', async () => {
    selectQueue.push(
      [instanceRow({ serialNumber: 'SN-1', lotId: null })],
      [instanceRow({ serialNumber: 'SN-2', lotId: LOT_ID })],
    );
    const result = await linkPartInstancesToLots({
      lotByNomenclature: { [NOM_ID]: { id: LOT_ID, lotNo: 'П-000001' } },
      items: [
        { nomenclatureId: NOM_ID, serialNumber: 'SN-1' },
        { nomenclatureId: NOM_ID, serialNumber: 'SN-2' },
      ],
      actor,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.linked).toBe(1);
      expect(result.skipped).toBe(1);
    }
    expect(updates).toHaveLength(1);
    expect(updates[0]?.values.lotId).toBe(LOT_ID);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.values.eventType).toBe('lot_link');
  });

  it('автопривязка пропускает позицию без партии', async () => {
    const result = await linkPartInstancesToLots({
      lotByNomenclature: { [OTHER_NOM_ID]: { id: OTHER_LOT_ID, lotNo: 'П-000002' } },
      items: [{ nomenclatureId: NOM_ID, serialNumber: 'SN-1' }],
      actor,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.linked).toBe(0);
      expect(result.skipped).toBe(1);
    }
    expect(updates).toHaveLength(0);
    expect(inserts).toHaveLength(0);
  });
});
