import { beforeEach, describe, expect, it, vi } from 'vitest';

// Дверь услуг (B5a-2 2b-1): полевой патч в строгую directory_services со sync_status='pending',
// отказ на неизвестные поля, на несуществующие марки и на полного дубля карточки.

const state = vi.hoisted(() => ({
  selectByTable: new Map<unknown, any[][]>(),
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  updates: [] as Array<{ table: unknown; set: Record<string, unknown> }>,
  published: [] as any[],
  canonicalText: '[]',
  updateBase: {} as Record<string, unknown>,
}));

vi.mock('../database/db.js', () => {
  const db = {
    select: vi.fn(() => {
      let currentTable: unknown;
      const chain: any = {
        from: vi.fn((table: unknown) => {
          currentTable = table;
          return chain;
        }),
        where: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          const queue = state.selectByTable.get(currentTable);
          const result = queue && queue.length > 0 ? queue.shift()! : [];
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    }),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: Record<string, unknown>) => {
        state.inserts.push({ table, values });
        return {
          onConflictDoUpdate: vi.fn(() => ({ returning: vi.fn(async () => [{ ...values }]) })),
        };
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((set: Record<string, unknown>) => {
        state.updates.push({ table, set });
        return { where: vi.fn(() => ({ returning: vi.fn(async () => [{ ...state.updateBase, ...set }]) })) };
      }),
    })),
    execute: vi.fn(async () => ({ rows: [{ t: state.canonicalText }] })),
  };
  return { db };
});

vi.mock('./sync/syncChangeService.js', () => ({
  recordSyncChanges: vi.fn(async (_actor: unknown, changes: any[]) => {
    state.published.push(...changes);
  }),
}));

const { directoryEngineBrands, directoryServices, entities, entityTypes } = await import('../database/schema.js');
const { createServiceStrict, getServiceStrict, patchServiceStrict } = await import('./serviceStrictService.js');

const ACTOR = { id: 'u1', username: 'test-admin', role: 'admin' };
const SERVICE_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const BRAND_ID = 'bbbbbbbb-0000-0000-0000-000000000002';
const TYPE_ID = 'cccccccc-0000-0000-0000-000000000003';

function serviceRow(over: Record<string, unknown> = {}) {
  return {
    id: SERVICE_ID,
    name: 'Ремонт головки',
    isActive: true,
    metadataJson: null,
    legacyServiceEntityId: null,
    deprecatedAt: null,
    createdAt: 1,
    updatedAt: 2,
    deletedAt: null,
    syncStatus: 'synced',
    description: 'Описание',
    unit: 'шт',
    price: 1000,
    engineBrandIdsJson: null,
    ...over,
  };
}

beforeEach(() => {
  state.selectByTable.clear();
  state.inserts = [];
  state.updates = [];
  state.published = [];
  state.canonicalText = '[]';
  state.updateBase = serviceRow();
});

describe('patchServiceStrict', () => {
  it('отклоняет неизвестные поля', async () => {
    const r = await patchServiceStrict(SERVICE_ID, { price: 10, part_ids: ['x'] }, ACTOR);
    expect(r).toEqual({ ok: false, error: 'неизвестные поля услуги: part_ids' });
    expect(state.updates).toHaveLength(0);
  });

  it('отклоняет неверный id', async () => {
    const r = await patchServiceStrict('не-uuid', { price: 10 }, ACTOR);
    expect(r.ok).toBe(false);
  });

  it('услуга не найдена', async () => {
    state.selectByTable.set(directoryServices, [[]]);
    const r = await patchServiceStrict(SERVICE_ID, { price: 10 }, ACTOR);
    expect(r).toEqual({ ok: false, error: 'услуга не найдена' });
  });

  it('холостой патч не пишет и не бампит строку', async () => {
    state.selectByTable.set(directoryServices, [[serviceRow()]]);
    const r = await patchServiceStrict(SERVICE_ID, {}, ACTOR);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.changed).toBe(false);
    expect(state.updates).toHaveLength(0);
  });

  it('пишет присланные поля со статусом pending', async () => {
    state.selectByTable.set(directoryServices, [[serviceRow()], []]);
    state.selectByTable.set(directoryEngineBrands, [[{ id: BRAND_ID }]]);
    state.canonicalText = '["bbbbbbbb-0000-0000-0000-000000000002"]';
    const r = await patchServiceStrict(SERVICE_ID, { price: 2500, engine_brand_ids: [BRAND_ID] }, ACTOR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.changed).toBe(true);
    expect(r.row['price']).toBe(2500);
    expect(r.row['engine_brand_ids']).toEqual([BRAND_ID]);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]?.set['price']).toBe(2500);
    expect(state.updates[0]?.set['engineBrandIdsJson']).toBe('["bbbbbbbb-0000-0000-0000-000000000002"]');
    expect(state.updates[0]?.set['syncStatus']).toBe('pending');
  });

  it('отклоняет несуществующую марку двигателя', async () => {
    state.selectByTable.set(directoryServices, [[serviceRow()]]);
    state.selectByTable.set(directoryEngineBrands, [[]]);
    const r = await patchServiceStrict(SERVICE_ID, { engine_brand_ids: [BRAND_ID] }, ACTOR);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(BRAND_ID);
    expect(state.updates).toHaveLength(0);
  });

  it('отклоняет полного дубля карточки', async () => {
    state.selectByTable.set(directoryServices, [[serviceRow()], [{ id: 'dddddddd-0000-0000-0000-000000000004' }]]);
    const r = await patchServiceStrict(SERVICE_ID, { unit: 'шт' }, ACTOR);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Дубликат');
    expect(state.updates).toHaveLength(0);
  });
});

describe('createServiceStrict', () => {
  it('требует имя', async () => {
    const r = await createServiceStrict({ price: 10 }, ACTOR);
    expect(r.ok).toBe(false);
    expect(state.inserts).toHaveLength(0);
  });

  it('создаёт строгую строку и публикует entities', async () => {
    state.selectByTable.set(entityTypes, [[{ id: TYPE_ID }]]);
    state.selectByTable.set(directoryServices, [[], []]);
    const r = await createServiceStrict({ id: SERVICE_ID, name: 'Новая услуга', unit: 'шт', price: 0 }, ACTOR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.row['name']).toBe('Новая услуга');
    const tables = state.inserts.map((i) => i.table);
    expect(tables).toContain(entities);
    expect(tables).toContain(directoryServices);
    const strict = state.inserts.find((i) => i.table === directoryServices);
    expect(strict?.values['syncStatus']).toBe('pending');
    expect(state.published).toHaveLength(1);
    expect(state.published[0]?.tableName).toBe('entities');
  });

  it('не создаёт вторую услугу с тем же id', async () => {
    state.selectByTable.set(entityTypes, [[{ id: TYPE_ID }]]);
    state.selectByTable.set(directoryServices, [[serviceRow()]]);
    const r = await createServiceStrict({ id: SERVICE_ID, name: 'Ремонт головки' }, ACTOR);
    expect(r).toEqual({ ok: false, error: 'услуга с таким id уже есть' });
    expect(state.inserts).toHaveLength(0);
  });
});

describe('getServiceStrict', () => {
  it('отдаёт карточку с разобранными марками', async () => {
    state.selectByTable.set(directoryServices, [[serviceRow({ engineBrandIdsJson: `["${BRAND_ID}"]` })]]);
    const r = await getServiceStrict(SERVICE_ID);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.row['engine_brand_ids']).toEqual([BRAND_ID]);
  });
});
