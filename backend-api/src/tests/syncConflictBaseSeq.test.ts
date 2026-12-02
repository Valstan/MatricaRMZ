import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName, operatorRolePermissions } from '@matricarmz/shared';

import { entities, entityTypes, operations } from '../database/schema.js';
import { makeInsertChain, makeTxSelectFromTableMap } from './utils/dbMockHelpers.js';

/**
 * Конфликт по.seq на РЕАЛЬНОМ пути записи (аудит 2026-11-29, F-D01 и F-D03).
 *
 * Прежде сервер штамповал `last_server_seq` свежим номером журнала ДО сверки
 * конфликта, и сверка сравнивала именно его ⇒ отказ по устареванию был
 * недостижим: строка с ЧУЖИМ (старым) содержимым проходила как обычная правка и
 * откатывала чужую работу по всему парку. Тест идёт через `writeSyncChanges`
 * (а не прямым `applyPushBatch`, как в соседнем syncOperationsPush.test.ts) —
 * именно эта разница и ломала гейт в проде.
 *
 * Второе: клиентское `updated_at` без потолка. Часы машины могут отставать на
 * годы (офлайн-правка) — это нормально. Но упреждение на годы — подделка: с ним
 * гейт LWW отвергал ЛЮБУЮ легитимную более позднюю правку, и поле замирало.
 */

const ENGINE_ID = '11111111-1111-4111-8111-111111111111';
const OP_ID = '22222222-2222-4222-8222-222222222222';
const FRESH_SEQ = 9;

let txRowsByTable = new Map<unknown, any[]>();
let insertedRows: any[] = [];

const txMock: any = {
  insert: vi.fn(() => {
    const chain: any = makeInsertChain();
    const values = chain.values;
    chain.values = vi.fn((rows: any) => {
      insertedRows.push(...(Array.isArray(rows) ? rows : [rows]));
      return values(rows);
    });
    return chain;
  }),
  select: vi.fn(),
  update: vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(async () => ({})),
    })),
  })),
};

vi.mock('../ledger/ledgerService.js', () => ({
  getLedgerLastSeq: vi.fn(async () => 0),
  signAndAppendDetailed: vi.fn(async (payloads: any[]) => ({
    applied: payloads.length,
    lastSeq: FRESH_SEQ,
    blockHeight: 0,
    signed: payloads.map((p: any) => ({ ...p, seq: FRESH_SEQ })),
  })),
}));

// Гейт прав записи: без прав инженера строка отсекается РАНЬШЕ сверки конфликта,
// и проверка конфликта не проверялась бы.
vi.mock('../auth/permissions.js', () => ({
  getEffectivePermissionsForUser: vi.fn(async () => operatorRolePermissions('engineer')!),
}));

vi.mock('../database/db.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        // JOIN-ы нужны сверке номеров двигателей (`kickEngineNumberReconcile` после
        // push'а по `entities`): без них падение приходило в БОЕВОЙ журнал
        // `critical-events.ndjson` как «engine rmz numbers reconcile failed» —
        // и разработчик читал тестовый шум как провал парка (промт КАРМАНА #883).
        innerJoin: vi.fn(() => joinChain()),
        leftJoin: vi.fn(() => joinChain()),
        where: vi.fn(() => joinChain()),
        orderBy: vi.fn(() => joinChain()),
        limit: vi.fn(async () => []),
      })),
    })),
    transaction: vi.fn(async (cb: any) => cb(txMock)),
  },
}));

const { writeSyncChanges } = await import('../services/sync/syncWriteService.js');

/** Цепочка запроса мока: JOIN-ы и where возвращают её же, limit — пустой результат. */
function joinChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {
    innerJoin: vi.fn(() => chain),
    leftJoin: vi.fn(() => chain),
    where: vi.fn(() => chain),
    orderBy: vi.fn(() => chain),
    limit: vi.fn(async () => []),
  };
  return chain;
}

function opRow(lastServerSeq: number | null, updatedAt: number) {
  return {
    id: OP_ID,
    engine_entity_id: ENGINE_ID,
    operation_type: 'repair_history_entry',
    status: 'done',
    note: 'Правка клиента',
    performed_at: updatedAt,
    performed_by: 'operator1',
    meta_json: JSON.stringify({ kind: 'repair_history', entryType: 'manual' }),
    created_at: 1,
    updated_at: updatedAt,
    last_server_seq: lastServerSeq,
    deleted_at: null,
    sync_status: 'pending',
  };
}

const ACTOR = { id: 'emp-1', username: 'operator1', role: 'engineer', clientId: 'c1' };

beforeEach(() => {
  txRowsByTable = new Map();
  insertedRows = [];
  vi.clearAllMocks();
  txMock.select.mockImplementation(makeTxSelectFromTableMap(txRowsByTable));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  txRowsByTable.set(entityTypes, []);
  txRowsByTable.set(entities, [{ id: ENGINE_ID, typeId: '44444444-4444-4444-4444-444444444444' }]);
});

describe('writeSyncChanges: отставшая правка клиента не откатывает чужую (F-D01)', () => {
  it('клиент с базой 5 не перетирает серверную версию 7 — отказ назван', async () => {
    // Серверная копия новее: её писали после того, как клиент увидел версию 5.
    txRowsByTable.set(operations, [
      {
        id: OP_ID,
        engineEntityId: ENGINE_ID,
        operationType: 'repair_history_entry',
        status: 'done',
        note: 'Серверная версия',
        performedAt: 5000,
        performedBy: 'server',
        metaJson: null,
        createdAt: 1,
        updatedAt: 5000,
        deletedAt: null,
        lastServerSeq: 7,
      },
    ]);

    const res = await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.Operations,
          row: opRow(5, 1000) as any,
          row_id: OP_ID,
        },
      ],
      ACTOR as any,
    );

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.Operations);
    expect(skipped.map((r: any) => r.row_id)).toContain(OP_ID);
    expect(skipped.find((r: any) => r.row_id === OP_ID)?.reason).toBe('lww_rejected');
    // Содержимое чужой правки в базу не попало.
    const written = insertedRows.filter((r: any) => r?.id === OP_ID);
    expect(written.every((r: any) => r.note !== 'Правка клиента')).toBe(true);
  });

  it('клиент с актуальной базой 7 — правка применяется', async () => {
    txRowsByTable.set(operations, [
      {
        id: OP_ID,
        engineEntityId: ENGINE_ID,
        operationType: 'repair_history_entry',
        status: 'done',
        note: 'Серверная версия',
        performedAt: 1000,
        performedBy: 'server',
        metaJson: null,
        createdAt: 1,
        updatedAt: 1000,
        deletedAt: null,
        lastServerSeq: 7,
      },
    ]);

    const res = await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.Operations,
          row: opRow(7, 5000) as any,
          row_id: OP_ID,
        },
      ],
      ACTOR as any,
    );

    const skipped = res.skipped.filter((r: any) => r.table === SyncTableName.Operations);
    expect(skipped.map((r: any) => r.row_id)).not.toContain(OP_ID);
  });
});

describe('writeSyncChanges: клиентское время из будущего ограничено (F-D03)', () => {
  it('updated_at «год 9999» не доходит до базы', async () => {
    const farFuture = Date.UTC(9999, 0, 1);
    await writeSyncChanges(
      [
        {
          type: 'upsert',
          table: SyncTableName.Operations,
          row: opRow(null, farFuture) as any,
          row_id: OP_ID,
        },
      ],
      ACTOR as any,
    );

    const written = insertedRows.filter((r: any) => r?.id === OP_ID);
    expect(written.length).toBeGreaterThan(0);
    for (const row of written) {
      expect(Number(row.updatedAt ?? row.updated_at)).toBeLessThan(farFuture);
      expect(Number(row.updatedAt ?? row.updated_at)).toBeLessThanOrEqual(Date.now() + 10 * 60 * 1000);
    }
  });
});
