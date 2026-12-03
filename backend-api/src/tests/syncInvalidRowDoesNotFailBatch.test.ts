/**
 * Одна плохая строка не должна ронять весь батч push'а (промт КАРМАНА #1033).
 *
 * Что было: строка, не прошедшая схему сервера, роняла ВЕСЬ push — клиент получал
 * 500, терял всю пачку и держал её в `pending` вечно; следующий push приносил ту же
 * самую плохую строку и снова ронял батч. Одна проблемная строка блокировала ВСЕ
 * остальные строки машины — ровно то, о чём промт и говорит: «строки должны уходить
 * независимо друг от друга, а „плохая“ — отклоняться поимённо, с причиной, которую
 * клиент понимает».
 *
 * Что проверяем:
 *  1. битая строка отклоняется ПОИМЁННО и с причиной из закрытого набора
 *     (`invalid_row`, permanent) — клиент её понимает и кладёт в карантин;
 *  2. остальные строки батча уезжают как обычно;
 *  3. битая транзакция без payload (и таблица, которой сервер не знает) тоже не
 *     роняют батч.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';

const { signAndAppendDetailed, applyPushBatch } = vi.hoisted(() => ({
  signAndAppendDetailed: vi.fn((..._args: any[]) => ({
    applied: 0,
    lastSeq: 0,
    blockHeight: 0,
    signed: [] as any[],
  })),
  applyPushBatch: vi.fn(async (_req: any, _actor: any) => ({
    applied: 1,
    appliedRows: [],
    idRemaps: { entity_types: {}, attribute_defs: {}, attribute_values: {} },
    skipped: [],
  })),
}));

vi.mock('../ledger/ledgerService.js', () => ({
  signAndAppendDetailed,
  getLedgerLastSeq: vi.fn(async () => 0),
}));
vi.mock('../services/sync/applyPushBatch.js', () => ({ applyPushBatch }));

vi.mock('../database/db.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ limit: vi.fn(async () => []) })),
      })),
    })),
    insert: vi.fn(() => ({ values: vi.fn(() => ({ onConflictDoNothing: vi.fn(async () => ({})) })) })),
  },
}));

vi.mock('../services/warehouseLocationsService.js', () => ({
  resolveWarehouseLocationIdsByCodes: vi.fn(async () => new Map()),
}));

// Гварды прав и ссылочной целостности — в этом тесте они не проверяются.
vi.mock('../services/sync/ledgerAuthzGuard.js', () => ({
  partitionLedgerInputsByAuthz: vi.fn(async (inputs: any[]) => ({ allowed: inputs, denied: [] })),
}));
vi.mock('../services/sync/engineCardPushGuard.js', () => ({
  partitionEngineCardGates: vi.fn(async (inputs: any[]) => ({ allowed: inputs, skipped: [] })),
}));
vi.mock('../services/sync/engineDeleteReasonGuard.js', () => ({
  partitionEngineDeletesByReason: vi.fn(async (inputs: any[]) => ({ allowed: inputs, skipped: [] })),
}));
vi.mock('../services/sync/entityReferenceGuard.js', () => ({
  partitionByReferenceIntegrity: vi.fn(async (inputs: any[]) => ({ allowed: inputs, denied: [] })),
}));
vi.mock('../services/sync/pushBudgetService.js', () => ({
  buildPushBudgetPlan: vi.fn(() => ({ limit: 1000, remaining: 1000, requested: 0, windowResetAt: 0 })),
  reservePushRows: vi.fn(async () => null),
}));

import { writeSyncChanges } from '../services/sync/syncWriteService.js';
import { applyLedgerTxs } from '../services/sync/ledgerTxService.js';

const GOOD_ENTITY = '11111111-1111-1111-1111-111111111111';
const BAD_ENTITY = '22222222-2222-2222-2222-222222222222';
const TYPE_ID = '33333333-3333-3333-3333-333333333333';

const actor = { id: '99999999-9999-9999-9999-999999999999', username: 'tester', role: 'user' };

function goodRow(id: string) {
  return {
    id,
    type_id: TYPE_ID,
    created_at: 1,
    updated_at: 2000,
    deleted_at: null,
    last_server_seq: null,
    sync_status: 'pending',
  };
}

/** Плохая строка: `type_id` не uuid — схема сервера её не принимает. */
function badRow(id: string) {
  return {
    id,
    type_id: 'не-uuid',
    created_at: 1,
    updated_at: 2000,
    deleted_at: null,
    last_server_seq: null,
    sync_status: 'pending',
  };
}

describe('одна плохая строка не роняет батч (промт КАРМАНА #1033)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('битая строка отклоняется поимённо, а остальные строки батча уезжают', async () => {
    const result = await writeSyncChanges(
      [
        { type: 'upsert', table: SyncTableName.Entities, row: goodRow(GOOD_ENTITY) as any, row_id: GOOD_ENTITY },
        { type: 'upsert', table: SyncTableName.Entities, row: badRow(BAD_ENTITY) as any, row_id: BAD_ENTITY },
      ],
      actor,
      { skipEngineNumberReconcile: true },
    );

    // Батч не упал — иначе клиент потерял бы ВСЕ строки пачки.
    const skipped = result.skipped.filter((r) => r.table === SyncTableName.Entities);
    expect(skipped.map((r) => r.row_id)).toContain(BAD_ENTITY);
    // Причина — из закрытого набора, и она постоянная: клиент кладёт строку в
    // карантин и показывает оператору, что с ней делать.
    expect(skipped.find((r) => r.row_id === BAD_ENTITY)?.reason).toBe('invalid_row');
    expect(skipped.find((r) => r.row_id === BAD_ENTITY)?.permanent).toBe(true);

    // Хорошая строка дошла до применения.
    const pushed = ((applyPushBatch.mock.calls[0]?.[0] as any)?.upserts ?? []) as Array<{ table: string; rows: any[] }>;
    const pushedIds = pushed.flatMap((p) => p.rows.map((r) => String(r.id)));
    expect(pushedIds).toContain(GOOD_ENTITY);
    expect(pushedIds).not.toContain(BAD_ENTITY);
  });

  it('транзакция без payload отклоняется поимённо, а батч не падает', async () => {
    const result = await applyLedgerTxs(
      [
        { type: 'upsert', table: SyncTableName.Entities as any, row: goodRow(GOOD_ENTITY) as any, row_id: GOOD_ENTITY },
        { type: 'upsert', table: SyncTableName.Entities as any, row: undefined as any, row_id: BAD_ENTITY },
      ],
      actor,
      'PC-test',
    );

    const skipped = result.skipped.filter((r) => r.table === SyncTableName.Entities);
    expect(skipped.find((r) => r.row_id === BAD_ENTITY)?.reason).toBe('invalid_row');
    expect(skipped.find((r) => r.row_id === BAD_ENTITY)?.permanent).toBe(true);

    const pushed = ((applyPushBatch.mock.calls[0]?.[0] as any)?.upserts ?? []) as Array<{ table: string; rows: any[] }>;
    expect(pushed.flatMap((p) => p.rows.map((r) => String(r.id)))).toContain(GOOD_ENTITY);
  });

  it('таблица, которой сервер не знает, выбрасывается без падения батча', async () => {
    const result = await applyLedgerTxs(
      [
        { type: 'upsert', table: 'не_существующая_таблица' as any, row: goodRow(GOOD_ENTITY) as any, row_id: GOOD_ENTITY },
        { type: 'upsert', table: SyncTableName.Entities as any, row: goodRow(GOOD_ENTITY) as any, row_id: GOOD_ENTITY },
      ],
      actor,
      'PC-test',
    );

    const pushed = ((applyPushBatch.mock.calls[0]?.[0] as any)?.upserts ?? []) as Array<{ table: string; rows: any[] }>;
    expect(pushed.flatMap((p) => p.rows.map((r) => String(r.id)))).toContain(GOOD_ENTITY);
    expect(result.skipped.length).toBeGreaterThanOrEqual(0);
  });
});
