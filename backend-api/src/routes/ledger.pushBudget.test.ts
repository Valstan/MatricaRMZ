/**
 * Промт КАРМАНА #429 (находка F-D07 аудита 2026-11-29): на клиентском push не было
 * потолка на объём записи — 5000 транзакций на запрос и общий rate-limit 600 req/мин
 * на IP. Каждая строка подписывается и получает свой `seq`, то есть попадает в журнал
 * навсегда, а журнал один на весь парк: вытягивать его обязаны все клиенты.
 *
 * Тест на МАРШРУТ (`POST /ledger/tx/submit`), а не только на внутреннюю функцию:
 * подменяются база, журнал и apply — а правило бюджета, подпись строк, отбор no-op
 * строк (Step 0.5) и сборка ответа остаются настоящими. Иначе правку можно было бы
 * «заменить» новым модулем, не включив его в путь клиента.
 *
 * Что проверяем:
 *  - push сверх бюджета отклоняется понятным кодом (429) и НИ ОДНА строка не пишется;
 *  - в ответе видны остаток бюджета и время обновления окна;
 *  - push в пределах бюджета проходит, `applied_rows` приходит как раньше;
 *  - no-op строки (содержимое не изменилось) бюджет НЕ расходуют;
 *  - без `client_id` бюджет всё равно действует (считается по аккаунту);
 *  - поток (строк в минуту) ограничивает отдельно от окна;
 *  - потолок размера батча настраивается;
 *  - отказ виден в журнале действий: кто, какая машина, сколько просил, сколько осталось.
 */
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  actor: null as { id: string; role: string; username: string } | null,
  /** Строки, записанные в журнал действий (audit_log). */
  auditRows: [] as Array<Record<string, unknown>>,
  /** Серверные копии строк attribute_values — источник правила «содержимое не изменилось». */
  serverAttributeValues: [] as Array<Record<string, unknown>>,
  /** Что ушло в журнал (подписанные строки). */
  signed: [] as Array<Record<string, unknown>>,
  /** Что применено в таблицы PG. */
  appliedRows: [] as Array<Record<string, unknown>>,
}));

// База: подмена. Пишем только в счётчик строк журнала действий и отдаём серверные
// копии строк (нужны правилу «содержимое не изменилось»).
vi.mock('../database/db.js', async () => {
  const { attributeValues } = await import('../database/schema.js');
  return {
    db: {
      insert: () => ({
        values: async (values: Record<string, unknown>) => {
          h.auditRows.push(values);
          return values;
        },
      }),
      select: (_fields?: unknown) => {
        let table: unknown = null;
        const q: Record<string, unknown> = {
          from: (t: unknown) => {
            table = t;
            return q;
          },
          where: () => q,
          orderBy: () => q,
          limit: async () => (table === attributeValues ? h.serverAttributeValues : []),
        };
        return q;
      },
      execute: async () => ({ rows: [] }),
    },
    pool: {},
  };
});

// Журнал: подменяем подпись — важно видеть, СКОЛЬКО строк ушло в журнал (при отказе — ноль).
vi.mock('../ledger/ledgerService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ledger/ledgerService.js')>();
  return {
    ...actual,
    signAndAppendDetailed: vi.fn(async (payloads: Array<Record<string, unknown>>) => {
      h.signed.push(...payloads);
      return {
        applied: payloads.length,
        lastSeq: payloads.length,
        blockHeight: 0,
        signed: payloads.map((p, i) => ({ ...p, seq: i + 1 })),
      };
    }),
    getLedgerLastSeq: vi.fn(async () => h.signed.length),
  };
});

// Применение в таблицы: подменяем — тесту важно лишь, дошло ли дело до apply.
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
        };
        changes.push(change);
        if (Array.isArray(opts?.collectChanges)) opts.collectChanges.push(change);
      }
    }
    h.appliedRows.push(...changes);
    return {
      applied: changes.length,
      appliedRows: changes,
      idRemaps: { entity_types: {}, attribute_defs: {}, attribute_values: {} },
      skipped: [],
      engineChanges: [],
    };
  }),
}));

// Гейты по строкам — не предмет теста: пропускаем всё, что пришло.
vi.mock('../services/sync/ledgerAuthzGuard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/ledgerAuthzGuard.js')>();
  return {
    ...actual,
    partitionLedgerInputsByAuthz: vi.fn(async (inputs: unknown[]) => ({ allowed: inputs, denied: [] })),
  };
});
vi.mock('../services/sync/engineCardPushGuard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/engineCardPushGuard.js')>();
  return { ...actual, partitionEngineCardGates: vi.fn(async (inputs: unknown[]) => ({ allowed: inputs, skipped: [] })) };
});
vi.mock('../services/sync/engineDeleteReasonGuard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/engineDeleteReasonGuard.js')>();
  return {
    ...actual,
    partitionEngineDeletesByReason: vi.fn(async (inputs: unknown[]) => ({ allowed: inputs, skipped: [] })),
  };
});
vi.mock('../services/sync/entityReferenceGuard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/entityReferenceGuard.js')>();
  return {
    ...actual,
    partitionByReferenceIntegrity: vi.fn(async (inputs: unknown[]) => ({ allowed: inputs, denied: [] })),
  };
});
vi.mock('../services/sync/workOrderNumberGuard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/sync/workOrderNumberGuard.js')>();
  return {
    ...actual,
    enforceWorkOrderNumberImmutability: vi.fn(async () => []),
    reportWorkOrderNumberHeals: vi.fn(() => {}),
  };
});
vi.mock('../services/warehouseLocationsService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/warehouseLocationsService.js')>();
  return { ...actual, resolveWarehouseLocationIdsByCodes: vi.fn(async () => new Map()) };
});

const { ledgerRouter } = await import('./ledger.js');

const OPERATOR = { id: 'u-op-1', role: 'operator', username: 'oper' };
const ENTITY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TS = 1_700_000_000_000;

function uuidOf(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

/** Строка значений атрибутов — таблица с правилом «содержимое не изменилось». */
function attrValueRow(index: number, opts: { updatedAt?: number; value?: string } = {}): Record<string, unknown> {
  return {
    id: uuidOf(index),
    entity_id: ENTITY_ID,
    attribute_def_id: DEF_ID,
    value_json: opts.value ?? `"v${index}"`,
    created_at: TS,
    updated_at: opts.updatedAt ?? TS + index,
    deleted_at: null,
    sync_status: 'synced',
  };
}

function tx(row: Record<string, unknown>): Record<string, unknown> {
  return { type: 'upsert', table: 'attribute_values', row, row_id: String(row.id) };
}

function app(): express.Express {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => {
    (req as unknown as { user: unknown }).user = h.actor;
    next();
  });
  a.use('/ledger', ledgerRouter);
  return a;
}

async function push(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await request(app()).post('/ledger/tx/submit').send(body);
  return { status: res.status, body: res.body };
}

beforeEach(() => {
  h.actor = OPERATOR;
  h.auditRows = [];
  h.serverAttributeValues = [];
  h.signed = [];
  h.appliedRows = [];
  // Потолки теста: маленькие, чтобы отказ наступил без тысяч строк.
  process.env.MATRICA_PUSH_ROW_BUDGET = '10';
  process.env.MATRICA_PUSH_BUDGET_WINDOW_MS = '3600000';
  process.env.MATRICA_PUSH_ROWS_PER_MINUTE = '1000';
  process.env.MATRICA_PUSH_MAX_ROWS_PER_REQUEST = '5000';
  process.env.MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER = '4';
});

afterEach(() => {
  delete process.env.MATRICA_PUSH_ROW_BUDGET;
  delete process.env.MATRICA_PUSH_BUDGET_WINDOW_MS;
  delete process.env.MATRICA_PUSH_ROWS_PER_MINUTE;
  delete process.env.MATRICA_PUSH_MAX_ROWS_PER_REQUEST;
  delete process.env.MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER;
});

describe('бюджет строк клиентского push (промт КАРМАНА #429)', () => {
  it('push сверх бюджета отклоняется понятным кодом, и ни одна строка не применена', async () => {
    const res = await push({
      client_id: 'PC-budget-over',
      txs: Array.from({ length: 12 }, (_, i) => tx(attrValueRow(i + 1))),
    });

    expect(res.status).toBe(429);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toBe('sync_push_budget_exhausted');
    expect(res.body.remaining).toBe(10);
    expect(res.body.requested).toBe(12);
    expect(res.body.limit).toBe(10);
    expect(typeof res.body.window_reset_at).toBe('number');
    expect(res.body.window_reset_at).toBeGreaterThan(Date.now());
    // Всё или ничего: в журнал не ушло ни одной строки, в таблицы — тоже.
    expect(h.signed).toHaveLength(0);
    expect(h.appliedRows).toHaveLength(0);
  });

  it('push в пределах бюджета проходит, applied_rows приходит как раньше', async () => {
    const res = await push({
      client_id: 'PC-budget-ok',
      txs: Array.from({ length: 5 }, (_, i) => tx(attrValueRow(i + 1))),
    });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.applied).toBe(5);
    expect(res.body.applied_rows).toHaveLength(5);
    expect(h.signed).toHaveLength(5);
    expect(h.appliedRows).toHaveLength(5);
  });

  it('no-op строки бюджет не расходуют: неизменённая строка в журнал не идёт', async () => {
    const noop = attrValueRow(100, { updatedAt: TS + 100, value: '"same"' });
    h.serverAttributeValues = [
      {
        entityId: ENTITY_ID,
        attributeDefId: DEF_ID,
        valueJson: '"same"',
        updatedAt: TS + 100,
        deletedAt: null,
      },
    ];

    const first = await push({ client_id: 'PC-noop', txs: [tx(noop)] });
    expect(first.status).toBe(200);
    // Содержимое не изменилось — строка в журнал не попала.
    expect(h.signed).toHaveLength(0);

    // Бюджет (10 строк) после no-op пуст: клиент в него упирается не зря.
    const second = await push({
      client_id: 'PC-noop',
      txs: Array.from({ length: 10 }, (_, i) => tx(attrValueRow(i + 1))),
    });
    expect(second.status).toBe(200);
    expect(h.signed).toHaveLength(10);

    // А вот сверх — отказ.
    const third = await push({ client_id: 'PC-noop', txs: [tx(attrValueRow(999))] });
    expect(third.status).toBe(429);
    expect(third.body.error).toBe('sync_push_budget_exhausted');
  });

  it('без client_id бюджет всё равно действует — считается по аккаунту', async () => {
    const res = await push({
      txs: Array.from({ length: 12 }, (_, i) => tx(attrValueRow(i + 1))),
    });

    expect(res.status).toBe(429);
    expect(res.body.error).toBe('sync_push_budget_exhausted');
    expect(res.body.scope).toBe('actor');
    expect(h.signed).toHaveLength(0);
    // Отказ виден в журнале действий.
    expect(h.auditRows).toHaveLength(1);
    expect(h.auditRows[0]!.action).toBe('sync.push_budget_exhausted');
    expect(h.auditRows[0]!.actor).toBe('oper');
  });

  it('отказ по бюджету пишется в журнал действий: кто, какая машина, сколько просил, сколько осталось', async () => {
    const res = await push({
      client_id: 'PC-audit',
      txs: Array.from({ length: 12 }, (_, i) => tx(attrValueRow(i + 1))),
    });
    expect(res.status).toBe(429);

    expect(h.auditRows).toHaveLength(1);
    const row = h.auditRows[0]!;
    expect(row.action).toBe('sync.push_budget_exhausted');
    expect(row.actor).toBe('oper');
    const payload = JSON.parse(String(row.payloadJson)) as Record<string, unknown>;
    expect(payload.clientId).toBe('PC-audit');
    expect(payload.requestedRows).toBe(12);
    expect(payload.remaining).toBe(10);
    expect(payload.limit).toBe(10);
  });

  it('поток (строк в минуту) ограничивает отдельно от окна', async () => {
    process.env.MATRICA_PUSH_ROWS_PER_MINUTE = '3';
    const res = await push({
      client_id: 'PC-flow',
      txs: Array.from({ length: 4 }, (_, i) => tx(attrValueRow(i + 1))),
    });

    expect(res.status).toBe(429);
    expect(res.body.error).toBe('sync_push_budget_exhausted');
    expect(res.body.reason).toBe('rate_limit');
    expect(res.body.limit).toBe(3);
    expect(h.signed).toHaveLength(0);
  });

  it('потолок размера батча настраивается', async () => {
    process.env.MATRICA_PUSH_MAX_ROWS_PER_REQUEST = '2';
    const res = await push({
      client_id: 'PC-batch-cap',
      txs: Array.from({ length: 3 }, (_, i) => tx(attrValueRow(i + 1))),
    });

    expect(res.status).toBe(400);
    expect(h.signed).toHaveLength(0);
  });
});
