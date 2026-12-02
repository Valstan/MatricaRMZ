/**
 * Отказ по устареванию должен быть НАЗВАН и per-row — иначе «очередь отправки
 * на сервер застряла» (промт КАРМАНА #633, машина PC54, 02.12.2026).
 *
 * Что было на живой машине (факты с прода, read-only):
 *  - очередь `erp_engine_inventory_lines` выросла со 129 до 1667 строк за
 *    десять минут (порог 15 мин), `entities` — 5, `operations` — 5;
 *  - серверный снимок пропусков той же машины: `conflict` по `entity_types` — 46,
 *    по `attribute_defs` — 317. Одни и те же числа — 01.12 14:52, 01.12 15:30,
 *    02.12 09:17: **одни и те же строки отвергались без малого сутки подряд**;
 *  - клиент по причине `conflict` НЕ снимает `pending` (политика
 *    `skipReasonPolicy`: снимает только по `lww_rejected`) ⇒ очередь не
 *    уменьшалась никогда, а эти строки съедали бюджет push'а каждый тик ⇒
 *    таблицы за ними в очереди (`erp_engine_inventory_lines`) не уезжали вовсе.
 *
 * Три правила, которые проверяет этот файл:
 *  1. отсев по seq — per-row отказ с именем `lww_rejected` (а НЕ падение всего
 *     батча `sync_conflict` и НЕ молчаливое выбрасывание строки);
 *  2. строка, отброшенная LWW-гейтом внутри upsert'а (`ON CONFLICT DO UPDATE
 *     ... WHERE` — она не возвращается в `RETURNING`), тоже названа: иначе
 *     клиент о ней не узнаёт и держит её `pending` вечно;
 *  3. правило 2 держится для ВСЕХ таблиц с LWW-гейтом, а не только для
 *     `operations` и `erp_engine_inventory_lines` (сторож по исходнику).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName, type SyncPushRequest } from '@matricarmz/shared';

import { applyPushBatch } from '../services/sync/applyPushBatch.js';
import { attributeDefs, entities, entityTypes, operations } from '../database/schema.js';
import { makeTxSelectFromTableMap } from './utils/dbMockHelpers.js';

const h = vi.hoisted(() => ({
  /** id, которые upsert реально записал (всё остальное отброшено LWW-гейтом). */
  writtenIds: [] as string[],
}));

let txRowsByTable = new Map<unknown, any[]>();

const txMock = {
  insert: vi.fn(() => ({
    values: vi.fn(() => ({
      onConflictDoUpdate: vi.fn(() => ({
        returning: vi.fn(async () => h.writtenIds.map((id) => ({ id }))),
      })),
      onConflictDoNothing: vi.fn(() => ({
        returning: vi.fn(async () => []),
      })),
      returning: vi.fn(async () => h.writtenIds.map((id) => ({ id }))),
    })),
  })),
  select: vi.fn(),
  update: vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(async () => ({})),
    })),
  })),
};

vi.mock('../ledger/ledgerService.js', () => ({
  getLedgerLastSeq: vi.fn(async () => 0),
  signAndAppendDetailed: vi.fn(async () => ({ applied: 0, lastSeq: 0, blockHeight: 0, signed: [] })),
}));

vi.mock('../database/db.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => []),
          orderBy: vi.fn(() => ({ limit: vi.fn(async () => []) })),
        })),
        orderBy: vi.fn(() => ({ limit: vi.fn(async () => []) })),
        limit: vi.fn(async () => []),
      })),
    })),
    transaction: vi.fn(async (cb: any) => cb(txMock)),
  },
}));

const TYPE_ID = '11111111-1111-1111-1111-111111111111';
const ENTITY_ID = '22222222-2222-2222-2222-222222222222';
const ATTR_DEF_ID = '33333333-3333-3333-3333-333333333333';
const OP_ID = '44444444-4444-4444-4444-444444444444';
const LINE_STALE = '55555555-5555-5555-5555-555555555555';
const LINE_FRESH = '66666666-6666-6666-6666-666666666666';

function entityRow(lastServerSeq: number | null, updatedAt: number) {
  return {
    id: ENTITY_ID,
    type_id: TYPE_ID,
    created_at: 1,
    updated_at: updatedAt,
    deleted_at: null,
    last_server_seq: lastServerSeq,
    sync_status: 'pending',
  };
}

function lineRow(id: string, lastServerSeq: number | null, updatedAt: number) {
  return {
    id,
    operation_id: OP_ID,
    engine_entity_id: TYPE_ID,
    line_key: `part-${id.slice(0, 4)}`,
    sort_order: 1,
    part_id: null,
    brand_managed: false,
    part_name: 'Вал',
    assembly_unit_number: '',
    part_number: '',
    stamped_number: '',
    bom_variant_group: null,
    quantity: 1,
    present: true,
    actual_qty: 0,
    repairable_qty: 0,
    scrap_qty: 0,
    replace_qty: 0,
    replenishment_branch: null,
    scrap_reason: '',
    in_completeness_act: false,
    in_defect_act: false,
    in_completeness_act_override: null,
    in_defect_act_override: null,
    has_own_number: null,
    has_own_number_override: null,
    selected: false,
    photos_json: null,
    created_at: 1,
    updated_at: updatedAt,
    last_server_seq: lastServerSeq,
    deleted_at: null,
    sync_status: 'pending',
  };
}

describe('отказ по устареванию назван и per-row (промт КАРМАНА #633)', () => {
  beforeEach(() => {
    txRowsByTable = new Map();
    h.writtenIds = [];
    vi.clearAllMocks();
    txMock.select.mockImplementation(makeTxSelectFromTableMap(txRowsByTable));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('entities: отсев по seq — per-row отказ lww_rejected, а не падение батча', async () => {
    // Серверная копия новее по номеру журнала ⇒ клиентская строка устарела.
    txRowsByTable.set(entityTypes, [{ id: TYPE_ID, code: 'engine' }]);
    txRowsByTable.set(entities, [
      { id: ENTITY_ID, typeId: TYPE_ID, updatedAt: 1000, deletedAt: null, lastServerSeq: 20 },
    ]);

    const req: SyncPushRequest = {
      client_id: 'PC54-test',
      upserts: [{ table: SyncTableName.Entities, rows: [entityRow(10, 2000)] }],
    };

    const res = await applyPushBatch(req, { id: 'u1', username: 'tester', role: 'engineer' });

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.Entities);
    expect(skipped.map((r: any) => r.row_id)).toContain(ENTITY_ID);
    // Имя причины — то, по которому клиент снимает `pending`.
    expect(skipped.find((r: any) => r.row_id === ENTITY_ID)?.reason).toBe('lww_rejected');
  });

  it('entity_types: отсев по seq назван, а не выброшен молча', async () => {
    // Раньше здесь стоял `allowConflicts: true` без `allowSyncConflicts`: батч не
    // падал, но и строка клиенту НЕ сообщалась ⇒ очередь не уменьшалась.
    txRowsByTable.set(entityTypes, [
      { id: TYPE_ID, code: 'engine', updatedAt: 1000, deletedAt: null, lastServerSeq: 20 },
    ]);

    const req: SyncPushRequest = {
      client_id: 'PC54-test',
      upserts: [
        {
          table: SyncTableName.EntityTypes,
          rows: [
            {
              id: TYPE_ID,
              code: 'engine',
              name: 'Двигатель',
              created_at: 1,
              updated_at: 2000,
              deleted_at: null,
              last_server_seq: 10,
              sync_status: 'pending',
            },
          ],
        },
      ],
    };

    const res = await applyPushBatch(req, { id: 'u1', username: 'tester', role: 'engineer' });

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.EntityTypes);
    expect(skipped.find((r: any) => r.row_id === TYPE_ID)?.reason).toBe('lww_rejected');
  });

  it('attribute_defs: отсев по seq назван, а не выброшен молча', async () => {
    txRowsByTable.set(entityTypes, [{ id: TYPE_ID, code: 'engine' }]);
    txRowsByTable.set(attributeDefs, [
      { id: ATTR_DEF_ID, entityTypeId: TYPE_ID, updatedAt: 1000, deletedAt: null, lastServerSeq: 20 },
    ]);

    const req: SyncPushRequest = {
      client_id: 'PC54-test',
      upserts: [
        {
          table: SyncTableName.AttributeDefs,
          rows: [
            {
              id: ATTR_DEF_ID,
              entity_type_id: TYPE_ID,
              code: 'name',
              name: 'Имя',
              data_type: 'text',
              is_required: false,
              sort_order: 1,
              meta_json: null,
              created_at: 1,
              updated_at: 2000,
              deleted_at: null,
              last_server_seq: 10,
              sync_status: 'pending',
            },
          ],
        },
      ],
    };

    const res = await applyPushBatch(req, { id: 'u1', username: 'tester', role: 'engineer' });

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.AttributeDefs);
    expect(skipped.find((r: any) => r.row_id === ATTR_DEF_ID)?.reason).toBe('lww_rejected');
  });

  it('строки списка деталей: отброшенная LWW-гейтом upsert названа lww_rejected', async () => {
    // Upsert записал только одну строку: вторую отбросил LWW-гейт
    // (`ON CONFLICT DO UPDATE ... WHERE`), и в `RETURNING` её нет.
    txRowsByTable.set(operations, [{ id: OP_ID }]);
    h.writtenIds = [LINE_FRESH];

    const req: SyncPushRequest = {
      client_id: 'PC54-test',
      upserts: [
        {
          table: SyncTableName.ErpEngineInventoryLines,
          rows: [lineRow(LINE_STALE, 20, 2000), lineRow(LINE_FRESH, 21, 2000)],
        },
      ],
    };

    const res = await applyPushBatch(req, { id: 'u1', username: 'tester', role: 'engineer' });

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.ErpEngineInventoryLines);
    expect(skipped.map((r: any) => r.row_id)).toContain(LINE_STALE);
    expect(skipped.find((r: any) => r.row_id === LINE_STALE)?.reason).toBe('lww_rejected');
    // Записанная строка применена, отброшенная — не применена, но названа.
    expect(res.applied).toBe(1);
  });
});

describe('сторож: LWW-гейт называет отказ у ВСЕХ таблиц с ним', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../services/sync/applyPushBatch.ts', import.meta.url)),
    'utf8',
  );

  /** Имя таблицы контракта по имени модели drizzle: `erpEngineInventoryLines` → `erp_engine_inventory_lines`. */
  function tableNameOf(drizzleProp: string): string | undefined {
    const snake = drizzleProp.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    return Object.values(SyncTableName).find((name) => name === snake);
  }

  it('каждая таблица, у которой upsert отсекает по времени, сообщает об отказе', () => {
    // Таблицы с LWW-гейтом: `setWhere: sql`${<table>.updatedAt} <= excluded.updated_at``.
    // Зеркала серверных дверей сюда НЕ входят: у них гейт написан через
    // `entry.drizzle`, и отказ у них означает «устаревший снимок публикатора» —
    // строка обязана остаться в очереди (см. следующий тест).
    const gated = Array.from(src.matchAll(/setWhere: sql`\$\{(\w+)\.updatedAt\} <= excluded\.updated_at`/g)).map(
      (m) => m[1],
    );
    expect(gated.length).toBeGreaterThan(0);
    expect(gated).not.toContain('entry');

    const reported = new Set<string>(
      Array.from(src.matchAll(/reportLwwRefusedRows\(SyncTableName\.(\w+)/g)).map(
        (m) => SyncTableName[m[1] as keyof typeof SyncTableName],
      ),
    );

    for (const prop of gated) {
      const tableName = tableNameOf(String(prop));
      expect(tableName, `таблица ${prop} не найдена в контракте синка`).toBeTruthy();
      expect(reported.has(String(tableName)), `таблица ${prop} не сообщает об отказе`).toBe(true);
    }
  });

  it('зеркала серверных дверей из правила исключены: их строки обязаны остаться в очереди', () => {
    // У зеркал отказ означает «устаревший снимок публикатора» — строка уедет
    // следующим тиком, свежим содержимым. Называть её `lww_rejected` нельзя:
    // клиент снял бы `pending` и правка потерялась бы.
    //
    // Блок режем по СЛЕДУЮЩЕМУ вызову отчёта, а не до конца файла: дальше по
    // коду идут обычные таблицы, которые отчёт зовут (резать «до конца файла»
    // нельзя — проверка ловила бы чужие вызовы).
    const mirrorStart = src.indexOf('for (const tableName of SERVER_MIRROR_TABLES)');
    expect(mirrorStart, 'блок зеркал не найден').toBeGreaterThan(0);
    const nextReport = src.indexOf('reportLwwRefusedRows(', mirrorStart);
    const mirrorBlock = src.slice(mirrorStart, nextReport === -1 ? src.length : nextReport);
    expect(mirrorBlock.length).toBeGreaterThan(0);
    expect(mirrorBlock).not.toContain('reportLwwRefusedRows');
  });
});
