import { beforeEach, describe, expect, it, vi } from 'vitest';

// Находка 21.12.2026: складское зеркало изделия теряло признаки.
//
// Факт (журнал `ledger_tx_index` стенда lane1, seq 1480): строку зеркала переписала
// запись через `POST /warehouse/nomenclature` — карточка позиции номенклатуры. Она
// прислала спеку, завёрнутую в `raw` (плоские признаки зеркала спрятались), и НЕ
// прислала `directoryKind`/`directoryRefId` — а сервер трактовал отсутствие поля как
// «обнулить». Итог: `directory_kind`/`directory_ref_id` пусты, спека вложенная ⇒ зеркало
// выпадало из среза «Продукция на заводе», отчёт пустел.
//
// Здесь — два правила, которые это закрывают:
//  1) частичное обновление позиции НЕ обнуляет признаки источника (`undefined` ≠ `null`);
//  2) повреждённое зеркало узнаётся по спеке и ЧИНИТСЯ, а не остаётся «занятой позицией».
//
// БД — табличная очередь, как в `warehouse.directoryPartDuplicateGate.test.ts`.

const state = vi.hoisted(() => ({
  selectByTable: new Map<unknown, any[][]>(),
  insertCalls: [] as Array<{ table: unknown; values: any }>,
  conflictUpdates: [] as Array<{ table: unknown; values: any; arg: any }>,
  ledgerCalls: [] as any[],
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
        innerJoin: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        orderBy: vi.fn(() => chain),
        groupBy: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          const queue = state.selectByTable.get(currentTable);
          const result = queue && queue.length > 0 ? queue.shift()! : [];
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    }),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: unknown) => {
        state.insertCalls.push({ table, values });
        const promise: any = Promise.resolve(undefined);
        promise.onConflictDoUpdate = vi.fn((arg: unknown) => {
          state.conflictUpdates.push({ table, values, arg });
          return Promise.resolve(undefined);
        });
        promise.onConflictDoNothing = vi.fn(() => Promise.resolve(undefined));
        return promise;
      }),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(() => Promise.resolve(undefined)) })),
    })),
  };
  return { db };
});

vi.mock('../ledger/ledgerService.js', () => ({
  signAndAppendDetailed: vi.fn((payloads: any[]) => {
    state.ledgerCalls.push(...payloads);
  }),
  signAndAppend: vi.fn(),
  getLedgerLastSeq: vi.fn(async () => 0),
  getLedgerSeqGap: vi.fn(async () => null),
  loadLedgerTableRows: vi.fn(async () => []),
  queryState: vi.fn(async () => []),
}));

import { erpEngineCards, erpNomenclature } from '../database/schema.js';
import { ensureProductNomenclatureMirror, upsertWarehouseNomenclature } from '../services/warehouseService.js';

const CARD_ID = '8251a725-eed7-4164-afc9-a35a10dbd164';
const CARD_NAME = 'ИЗДЕЛИЕ-1';

function nomUpsertArgs() {
  const call = state.conflictUpdates.filter((c) => c.table === erpNomenclature).at(-1);
  return (call?.arg?.set ?? {}) as Record<string, any>;
}

beforeEach(() => {
  state.selectByTable.clear();
  state.insertCalls.length = 0;
  state.conflictUpdates.length = 0;
  state.ledgerCalls.length = 0;
});

describe('запись позиции номенклатуры: признаки источника не обнуляются молча', () => {
  it('частичное обновление (поле не передали) сохраняет directory_kind и directory_ref_id', async () => {
    // Именно это делала карточка позиции: сохраняла строку без полей источника.
    state.selectByTable.set(erpNomenclature, [[]]);

    const res = await upsertWarehouseNomenclature({
      id: CARD_ID,
      code: '',
      name: CARD_NAME,
      itemType: 'product',
      category: 'assembly',
    });

    expect(res.ok).toBe(true);
    const set = nomUpsertArgs();
    // Поля не передали ⇒ сервер их НЕ пишет ⇒ прежние значения остаются.
    expect('directoryKind' in set).toBe(false);
    expect('directoryRefId' in set).toBe(false);
  });

  it('явный null снимает признаки — «снять» и «не передали» это разные вещи', async () => {
    state.selectByTable.set(erpNomenclature, [[]]);

    const res = await upsertWarehouseNomenclature({
      id: CARD_ID,
      code: '',
      name: CARD_NAME,
      itemType: 'product',
      directoryKind: null,
      directoryRefId: null,
    });

    expect(res.ok).toBe(true);
    const set = nomUpsertArgs();
    expect(set.directoryKind).toBeNull();
    expect(set.directoryRefId).toBeNull();
  });

  it('признаки, переданные явно, записываются как есть', async () => {
    state.selectByTable.set(erpNomenclature, [[]]);
    // Карточка изделия есть на сервере — иначе сервер не нашёл бы источник.
    state.selectByTable.set(erpEngineCards, [[{ productName: CARD_NAME }]]);

    const res = await upsertWarehouseNomenclature({
      id: CARD_ID,
      code: '',
      name: CARD_NAME,
      itemType: 'product',
      directoryKind: 'product',
      directoryRefId: CARD_ID,
    });

    expect(res.ok).toBe(true);
    const set = nomUpsertArgs();
    expect(set.directoryKind).toBe('product');
    expect(set.directoryRefId).toBe(CARD_ID);
  });
});

describe('зеркало карточки изделия: сохранение карточки не теряет признаки', () => {
  it('сохранение карточки изделия оставляет зеркало с признаками (плоская спека, ссылка на карточку)', async () => {
    // Здоровое зеркало: карточка изделия сохранена, имя не менялось ⇒ переписывать нечего.
    const healthy = {
      id: CARD_ID,
      code: '',
      sku: null,
      name: CARD_NAME,
      itemType: 'product',
      category: 'assembly',
      directoryKind: 'product',
      directoryRefId: CARD_ID,
      groupId: null,
      unitId: '84e73b42-5baa-42d0-b50f-5cac7e621686',
      barcode: null,
      minStock: null,
      maxStock: null,
      defaultBrandId: null,
      isSerialTracked: false,
      defaultWarehouseId: null,
      specJson: JSON.stringify({ source: 'product', productId: CARD_ID }),
      parentNomenclatureId: null,
      isActive: true,
      deletedAt: null,
    };
    state.selectByTable.set(erpNomenclature, [[healthy], [healthy]]);

    const res = await ensureProductNomenclatureMirror({ id: CARD_ID, name: CARD_NAME });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.id).toBe(CARD_ID);
    // Здоровое зеркало не трогаем — лишней записи в журнале быть не должно.
    expect(state.conflictUpdates.filter((c) => c.table === erpNomenclature)).toHaveLength(0);
  });

  it('повреждённое зеркало (признаки потеряны, спека вложенная) узнаётся и ЧИНИТСЯ', async () => {
    // Ровно та строка, что осталась на стенде после находки.
    const damaged = {
      id: CARD_ID,
      code: '',
      sku: null,
      name: CARD_NAME,
      itemType: 'product',
      category: 'assembly',
      directoryKind: null,
      directoryRefId: null,
      groupId: null,
      unitId: '84e73b42-5baa-42d0-b50f-5cac7e621686',
      barcode: null,
      minStock: null,
      maxStock: null,
      defaultBrandId: null,
      isSerialTracked: false,
      defaultWarehouseId: null,
      specJson: JSON.stringify({
        raw: JSON.stringify({ source: 'product', productId: CARD_ID }),
        propertyValues: {},
      }),
      parentNomenclatureId: null,
      isActive: true,
      deletedAt: null,
    };
    state.selectByTable.set(erpNomenclature, [[damaged], [damaged]]);
    state.selectByTable.set(erpEngineCards, [[{ productName: CARD_NAME }]]);

    const res = await ensureProductNomenclatureMirror({ id: CARD_ID, name: CARD_NAME });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.id).toBe(CARD_ID);
    const set = nomUpsertArgs();
    // Признаки восстановлены: ссылка на карточку и ПЛОСКАЯ спека.
    expect(set.directoryKind).toBe('product');
    expect(set.directoryRefId).toBe(CARD_ID);
    const spec = JSON.parse(String(set.specJson)) as Record<string, unknown>;
    expect(spec.source).toBe('product');
    expect(spec.productId).toBe(CARD_ID);
    // Обёртка `raw` развёрнута — спека снова плоская, зеркало узнаётся разбором.
    expect(spec.raw).toBeUndefined();
    // Прочие поля позиции не обнулены.
    expect(set.unitId).toBe('84e73b42-5baa-42d0-b50f-5cac7e621686');
    expect(set.itemType).toBe('product');
  });

  it('чужая позиция с тем же id — не зеркало: честный отказ, а не «чиним чужое»', async () => {
    const foreign = {
      id: CARD_ID,
      code: 'X-1',
      sku: null,
      name: 'Чужой товар',
      itemType: 'material',
      category: 'component',
      directoryKind: 'good',
      directoryRefId: null,
      groupId: null,
      unitId: null,
      barcode: null,
      minStock: null,
      maxStock: null,
      defaultBrandId: null,
      isSerialTracked: false,
      defaultWarehouseId: null,
      specJson: null,
      parentNomenclatureId: null,
      isActive: true,
      deletedAt: null,
    };
    state.selectByTable.set(erpNomenclature, [[foreign]]);

    const res = await ensureProductNomenclatureMirror({ id: CARD_ID, name: CARD_NAME });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('занят посторонней позицией');
    expect(state.conflictUpdates.filter((c) => c.table === erpNomenclature)).toHaveLength(0);
  });
});
