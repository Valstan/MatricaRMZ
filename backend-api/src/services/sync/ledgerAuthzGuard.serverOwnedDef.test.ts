import { beforeEach, describe, expect, it, vi } from 'vitest';

import { operatorRolePermissions } from '@matricarmz/shared';

// Table-aware in-memory db mock: очередь строк на таблицу; select().from(t)... снимает её.
const state = vi.hoisted(() => ({ selectByTable: new Map<unknown, any[][]>() }));

vi.mock('../../database/db.js', () => {
  const db = {
    select: vi.fn(() => {
      let currentTable: unknown;
      const chain: any = {
        from: vi.fn((table: unknown) => {
          currentTable = table;
          return chain;
        }),
        innerJoin: vi.fn(() => chain),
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
  };
  return { db };
});

vi.mock('../../auth/permissions.js', () => ({
  getEffectivePermissionsForUser: vi.fn(async () => operatorRolePermissions('engineer')!),
}));

const reservationState = vi.hoisted(() => ({ live: new Map<string, unknown>() }));
vi.mock('../engineReservationGuard.js', () => ({
  getLiveEngineReservations: vi.fn(async (ids: string[]) => {
    const out = new Map<string, unknown>();
    for (const id of ids) {
      const r = reservationState.live.get(id);
      if (r) out.set(id, r);
    }
    return out;
  }),
  invalidateEngineReservationCache: vi.fn(),
  readEngineReservations: vi.fn(async () => new Map()),
}));

const { attributeDefs, entityTypes } = await import('../../database/schema.js');
const { SyncTableName } = await import('@matricarmz/shared');
const { partitionLedgerInputsByAuthz } = await import('./ledgerAuthzGuard.js');

const SERVER_ONLY_META = JSON.stringify({ serverOnly: true });
const PASSWORD_HASH_DEF = {
  id: 'def-pwd',
  code: 'password_hash',
  metaJson: SERVER_ONLY_META,
  entityTypeId: 't-employee',
};

const OPERATOR = { id: 'emp-self', username: 'eng', role: 'engineer' };

beforeEach(() => {
  state.selectByTable.clear();
  reservationState.live.clear();
  state.selectByTable.set(entityTypes, [[{ id: 't-employee', code: 'employee' }]]);
});

/**
 * Клиентский push не переписывает определение под управлением сервера: ни код,
 * ни meta_json (флаг serverOnly). Иначе снятый флаг публиковал значения
 * (`password_hash`) в снапшот сотрудников — всем клиентам парка; переименование
 * уводило определение из множества credential (набор строится по текущему коду в БД).
 * Проверяются три пути: тот же id, новый id с той же парой (тип, код) и переименование.
 * (аудит 2026-11-29, F-B01)
 */
describe('ledger-гейт: определение под управлением сервера не переписывается (F-B01)', () => {
  it('тот же id + снятый флаг serverOnly — отказ', async () => {
    state.selectByTable.set(attributeDefs, [[PASSWORD_HASH_DEF], [PASSWORD_HASH_DEF]]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: SyncTableName.AttributeDefs,
        row: {
          id: 'def-pwd',
          entity_type_id: 't-employee',
          code: 'password_hash',
          name: 'Пароль (хэш)',
          data_type: 'text',
          is_required: false,
          sort_order: 9900,
          meta_json: null,
        },
        row_id: 'def-pwd',
      },
    ];
    const res = await partitionLedgerInputsByAuthz(inputs, OPERATOR);
    expect(res.denied.length).toBe(1);
    expect(res.denied[0]?.reason).toContain('server_owned_attr_def');
    expect(res.allowed.length).toBe(0);
  });

  it('новый id с той же парой (тип, код) — отказ', async () => {
    state.selectByTable.set(attributeDefs, [[], [PASSWORD_HASH_DEF]]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: SyncTableName.AttributeDefs,
        row: {
          id: 'def-new',
          entity_type_id: 't-employee',
          code: 'password_hash',
          name: 'Пароль (хэш)',
          data_type: 'text',
          is_required: false,
          sort_order: 9900,
          meta_json: null,
        },
        row_id: 'def-new',
      },
    ];
    const res = await partitionLedgerInputsByAuthz(inputs, OPERATOR);
    expect(res.denied.length).toBe(1);
    expect(res.denied[0]?.reason).toContain('server_owned_attr_def');
  });

  it('переименование серверного определения (id + новый код) — отказ', async () => {
    state.selectByTable.set(attributeDefs, [[PASSWORD_HASH_DEF], []]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: SyncTableName.AttributeDefs,
        row: {
          id: 'def-pwd',
          entity_type_id: 't-employee',
          code: 'password_hash_v2',
          name: 'Пароль (хэш)',
          data_type: 'text',
          is_required: false,
          sort_order: 9900,
          meta_json: null,
        },
        row_id: 'def-pwd',
      },
    ];
    const res = await partitionLedgerInputsByAuthz(inputs, OPERATOR);
    expect(res.denied.length).toBe(1);
    expect(res.denied[0]?.reason).toContain('server_owned_attr_def');
  });

  it('новое определение с серверным кодом на чужом типе — отказ', async () => {
    state.selectByTable.set(attributeDefs, [[], []]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: SyncTableName.AttributeDefs,
        row: {
          id: 'def-hack',
          entity_type_id: 't-employee',
          code: 'system_role',
          name: 'Системная роль',
          data_type: 'text',
          is_required: false,
          sort_order: 9900,
          meta_json: null,
        },
        row_id: 'def-hack',
      },
    ];
    const res = await partitionLedgerInputsByAuthz(inputs, OPERATOR);
    expect(res.denied.length).toBe(1);
    expect(res.denied[0]?.reason).toContain('server_owned_attr_def');
  });

  it('обычное новое определение — проходит', async () => {
    state.selectByTable.set(attributeDefs, [[], []]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: SyncTableName.AttributeDefs,
        row: {
          id: 'def-ok',
          entity_type_id: 't-employee',
          code: 'tare_weight',
          name: 'Тара',
          data_type: 'number',
          is_required: false,
          sort_order: 10,
          meta_json: null,
        },
        row_id: 'def-ok',
      },
    ];
    const res = await partitionLedgerInputsByAuthz(inputs, OPERATOR);
    expect(res.denied.length).toBe(0);
    expect(res.allowed.length).toBe(1);
  });
});
