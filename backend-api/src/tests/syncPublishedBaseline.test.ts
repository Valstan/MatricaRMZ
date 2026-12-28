/**
 * Промт КАРМАНА #503 — «Журнал синхронизации: правка значения атрибута не доезжает до машин парка».
 *
 * Дыра (механизм, снят на стенде 01.12.2026): серверная дверь (adminMasterdataService /
 * employeeAuthService / enginePhaseService) СНАЧАЛА пишет строку в БД, ПОТОМ публикует
 * payload, собранный из ЭТОЙ ЖЕ строки. Правило «содержимое не изменилось» сравнивало
 * публикуемый payload с ТЕКУЩЕЙ строкой БД ⇒ сравнение всегда совпадало ⇒ строка
 * выпадала из журнала, номера не получала, и pull никогда её не привозил. Тихий расход
 * данных сервер ↔ парк: правка в базе есть, в интерфейсе её не видно, ошибок нет.
 *
 * Что держит тест:
 *  (1) серверная дверь меняет значение ⇒ запись в журнале ЕСТЬ, номер строки свежий;
 *  (2) клиентский push неизменённой строки ⇒ записи в журнале НЕТ (клиентский путь не тронут);
 *  (3) строка, которую сервер НИКОГДА не публиковал, «неизменной» не считается;
 *  (4) серверная дверь публикует ровно то, что уже опубликовано ⇒ записи НЕТ
 *      (журнал остаётся логом ИЗМЕНЕНИЙ, а не потоком публикаций).
 *
 * На непочиненном коде (1) и (3) красные: строка выпадает из журнала.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';

const h = vi.hoisted(() => ({
  /** Текущее состояние БД: серверные копии строк `attribute_values`. */
  serverAttributeValues: [] as Array<Record<string, unknown>>,
  /** Журнал (`ledger_tx_index`): последние публикации строк. */
  publishedRows: [] as Array<Record<string, unknown>>,
  /** Что ушло в журнал (подписанные строки). */
  journal: [] as Array<Record<string, unknown>>,
  /** Что применено в таблицы PG. */
  applied: [] as Array<Record<string, unknown>>,
}));

// База: подмена. Текущие строки `attribute_values` (базовая линия клиентского правила)
// и журнал публикаций (базовая линия серверного правила).
vi.mock('../database/db.js', async () => {
  const { attributeValues } = await import('../database/schema.js');
  return {
    db: {
      insert: () => ({ values: async () => undefined }),
      select: (_fields?: unknown) => {
        let table: unknown = null;
        const q: Record<string, unknown> = {
          from: (t: unknown) => {
            table = t;
            return q;
          },
          where: () => q,
          orderBy: () => q,
          distinctOn: () => q,
          limit: async () => (table === attributeValues ? h.serverAttributeValues : []),
        };
        return q;
      },
      // Журнал публикаций читается сырым SQL (distinct on по паре «таблица + строка»).
      execute: async () => ({ rows: h.publishedRows }),
    },
    pool: {},
  };
});

// Журнал: подменяем подпись — тесту важно, СКОЛЬКО строк ушло в журнал и с каким номером.
vi.mock('../ledger/ledgerService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ledger/ledgerService.js')>();
  return {
    ...actual,
    signAndAppendDetailed: vi.fn(async (payloads: Array<Record<string, unknown>>) => {
      const last = h.journal.reduce((max, j) => Math.max(max, Number(j['seq'] ?? 0)), 100);
      const signed = payloads.map((p, i) => ({ ...p, seq: last + i + 1 }));
      h.journal.push(...signed);
      return { applied: signed.length, lastSeq: signed.at(-1)?.seq ?? 0, blockHeight: 0, signed };
    }),
    getLedgerLastSeq: vi.fn(async () => 100),
  };
});

// Применение в таблицы: подменяем — тесту важно лишь, дошло ли дело до apply и с каким
// номером журнала (номер строки ⇒ её доедет pull).
vi.mock('../services/sync/applyPushBatch.js', () => ({
  applyPushBatch: vi.fn(async (req: any, _actor: unknown, opts: any) => {
    const changes: Array<Record<string, unknown>> = [];
    for (const pack of req?.upserts ?? []) {
      for (const row of pack?.rows ?? []) {
        const change = {
          table: pack.table,
          rowId: String(row?.id ?? ''),
          op: 'upsert',
          payloadJson: JSON.stringify(row),
          row,
        };
        changes.push(change);
        if (Array.isArray(opts?.collectChanges)) opts.collectChanges.push(change);
      }
    }
    h.applied.push(...changes);
    return {
      applied: changes.length,
      idRemaps: { entity_types: {}, attribute_defs: {}, attribute_values: {} },
      skipped: [],
      engineChanges: [],
    };
  }),
}));

const { recordSyncChanges } = await import('../services/sync/syncChangeService.js');
const { writeSyncChanges } = await import('../services/sync/syncWriteService.js');

const ACTOR = { id: 'u-admin-1', username: 'admin', role: 'admin' };
const ENTITY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VALUE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const OLD_TS = 1_700_000_000_000;
const NEW_TS = OLD_TS + 5_000;
const OLD_SEQ = 100;

/** Payload значения атрибута — так его собирает серверная дверь. */
function valuePayload(opts: { value?: string; updatedAt?: number } = {}): Record<string, unknown> {
  return {
    id: VALUE_ID,
    entity_id: ENTITY_ID,
    attribute_def_id: DEF_ID,
    value_json: opts.value ?? '"Инженер"',
    created_at: OLD_TS,
    updated_at: opts.updatedAt ?? NEW_TS,
    deleted_at: null,
    sync_status: 'synced',
  };
}

/** Текущая строка БД (серверная копия) — дверь пишет её ДО публикации. */
function serverRow(opts: { value?: string; updatedAt?: number } = {}): Record<string, unknown> {
  return {
    entityId: ENTITY_ID,
    attributeDefId: DEF_ID,
    valueJson: opts.value ?? '"Инженер"',
    updatedAt: opts.updatedAt ?? NEW_TS,
    deletedAt: null,
  };
}

/** Последняя публикация строки в журнале (payload открытым текстом). */
function publishedRow(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    row_id: VALUE_ID,
    payload_json: JSON.stringify(payload),
    server_seq: OLD_SEQ,
    created_at: Number(payload['updated_at'] ?? OLD_TS),
  };
}

beforeEach(() => {
  h.serverAttributeValues = [];
  h.publishedRows = [];
  h.journal = [];
  h.applied = [];
});

describe('журнал синхронизации: серверная правка значения атрибута (промт КАРМАНА #503)', () => {
  it('(1) серверная дверь меняет значение ⇒ запись в журнале ЕСТЬ и номер строки свежий', async () => {
    // Дверь уже переписала строку в БД (новое значение), в журнале — старая публикация.
    h.serverAttributeValues = [serverRow()];
    h.publishedRows = [publishedRow(valuePayload({ value: '"Кладовщик"', updatedAt: OLD_TS }))];

    await recordSyncChanges(ACTOR, [
      {
        tableName: SyncTableName.AttributeValues,
        rowId: VALUE_ID,
        op: 'upsert',
        payload: valuePayload(),
      },
    ]);

    // Строка попала в журнал (на непочиненном коде — выпадает как «не изменилось»).
    expect(h.journal).toHaveLength(1);
    expect(String(h.journal[0]!['row_id'])).toBe(VALUE_ID);
    // Номер строки свежий — pull с курсором выше прежнего номера её привезёт.
    const appliedRow = h.applied[0]!['row'] as Record<string, unknown>;
    expect(Number(appliedRow['last_server_seq'])).toBeGreaterThan(OLD_SEQ);
  });

  it('(3) строка, которую сервер НИКОГДА не публиковал, «неизменной» не считается', async () => {
    // Строка в БД есть (дверь её создала), в журнале по ней — ни одной записи.
    h.serverAttributeValues = [serverRow()];
    h.publishedRows = [];

    await recordSyncChanges(ACTOR, [
      {
        tableName: SyncTableName.AttributeValues,
        rowId: VALUE_ID,
        op: 'upsert',
        payload: valuePayload(),
      },
    ]);

    expect(h.journal).toHaveLength(1);
    expect(String(h.journal[0]!['row_id'])).toBe(VALUE_ID);
  });

  it('(4) серверная дверь публикует ровно то, что уже опубликовано ⇒ записи НЕТ', async () => {
    const same = valuePayload({ value: '"Кладовщик"', updatedAt: OLD_TS });
    h.serverAttributeValues = [serverRow({ value: '"Кладовщик"', updatedAt: OLD_TS })];
    h.publishedRows = [publishedRow(same)];

    await recordSyncChanges(ACTOR, [
      {
        tableName: SyncTableName.AttributeValues,
        rowId: VALUE_ID,
        op: 'upsert',
        payload: same,
      },
    ]);

    // Журнал — лог изменений: повтор той же публикации записи не добавляет.
    expect(h.journal).toHaveLength(0);
  });
});

describe('журнал синхронизации: клиентский путь не тронут (промт КАРМАНА #503)', () => {
  it('(2) повторный push клиентом неизменённой строки ⇒ записи в журнале НЕТ', async () => {
    // Клиент шлёт ровно то, что сервер уже держит в БД, — правило клиента срабатывает.
    const row = valuePayload({ value: '"Кладовщик"', updatedAt: OLD_TS });
    h.serverAttributeValues = [serverRow({ value: '"Кладовщик"', updatedAt: OLD_TS })];
    h.publishedRows = [publishedRow(row)];

    await writeSyncChanges(
      [{ type: 'upsert', table: SyncTableName.AttributeValues, row, row_id: VALUE_ID }],
      { id: 'u-op-1', username: 'oper', role: 'operator', clientId: 'PC-noop' },
    );

    expect(h.journal).toHaveLength(0);
    // Подтверждение клиенту уходит как обычно: строка применена, pending снимется.
    expect(h.applied).toHaveLength(1);
  });

  it('(2) клиентский push ИЗМЕНИВШЕЙСЯ строки ⇒ запись в журнале ЕСТЬ', async () => {
    const row = valuePayload({ value: '"Мастер"', updatedAt: NEW_TS });
    h.serverAttributeValues = [serverRow({ value: '"Кладовщик"', updatedAt: OLD_TS })];
    h.publishedRows = [publishedRow(valuePayload({ value: '"Кладовщик"', updatedAt: OLD_TS }))];

    await writeSyncChanges(
      [{ type: 'upsert', table: SyncTableName.AttributeValues, row, row_id: VALUE_ID }],
      { id: 'u-op-1', username: 'oper', role: 'operator', clientId: 'PC-change' },
    );

    expect(h.journal).toHaveLength(1);
    expect(String(h.journal[0]!['row_id'])).toBe(VALUE_ID);
  });
});
