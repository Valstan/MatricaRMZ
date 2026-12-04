/**
 * Покрытие очереди машины в снимке диагностики.
 *
 * Инцидент 04.12.2026 (промт КАРМАНА #1164, машина `COMPUTER`): сервер отверг этой
 * машине 2 строки `erp_contract_payment_slots` («серверная копия строки новее»), а
 * тревога показала только `audit_log: 1` — таблицы отказа в снимке не было. Разбор
 * «по таблицам» уводил не туда, а реальный затор машины был больше видимого.
 *
 * Класс этот назван ещё 25.11.2026 (совет по «застрявшей очереди»): «в снимке нет
 * таблицы ⇒ сервер не видит этот класс». Тогда закрыли две таблицы — а перечисление
 * осталось, и класс вернулся на каждой новой таблице контракта. Поэтому список
 * таблиц очереди берётся ПО ФАКТУ (интроспекция локальной БД), а не перечислением.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { SqlExecutor } from '../../database/sqlExecutor.js';
import { resetPendingProbeCache } from './localPending.js';
import { countQueueCoverage } from './queueCoverage.js';

type Row = Record<string, unknown>;

function fakeExec(opts: {
  tables?: string[];
  rows?: Record<string, Row>;
  /** Таблицы, на которых запрос с `deleted_at` падает (колонки нет). */
  withoutDeletedAt?: string[];
}): SqlExecutor & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    async all(sql: string) {
      queries.push(sql);
      return (opts.tables ?? []).map((name) => ({ name })) as never;
    },
    async get(sql: string) {
      queries.push(sql);
      const table = /FROM "([^"]+)"/.exec(sql)?.[1] ?? '';
      if (opts.withoutDeletedAt?.includes(table) && sql.includes('deleted_at')) {
        throw new Error(`no such column: deleted_at`);
      }
      return (opts.rows?.[table] ?? {
        pendingCount: 0,
        errorCount: 0,
        stuckCount: 0,
        oldestPendingAt: null,
      }) as never;
    },
    async run() {
      return { changes: 0 };
    },
    async exec() {
      /* not used */
    },
    async transaction<T>(fn: () => Promise<T>) {
      return await fn();
    },
  };
}

beforeEach(() => {
  resetPendingProbeCache();
});

describe('покрытие очереди в снимке диагностики', () => {
  it('счёт по каждой таблице очереди: pending, error, застрявшие и самая старая', async () => {
    const exec = fakeExec({
      tables: ['erp_contract_payment_slots'],
      rows: {
        erp_contract_payment_slots: {
          pendingCount: 3,
          errorCount: 1,
          stuckCount: 2,
          oldestPendingAt: 1_796_294_401_289,
        },
      },
    });

    const coverage = await countQueueCoverage(exec, { now: 1_796_357_933_280 });

    expect(coverage.erp_contract_payment_slots).toEqual({
      pendingCount: 3,
      errorCount: 1,
      stuckCount: 2,
      oldestPendingAt: 1_796_294_401_289,
    });
  });

  it('таблица, которой не было в снимке, попадает в покрытие — разбор по таблицам полон', async () => {
    const exec = fakeExec({
      tables: ['chat_messages', 'erp_contract_payment_slots', 'notes'],
      rows: {
        notes: { pendingCount: 1, errorCount: 0, stuckCount: 1, oldestPendingAt: 100 },
      },
    });

    const coverage = await countQueueCoverage(exec, { now: 1_000_000 });

    expect(Object.keys(coverage).sort()).toEqual(['chat_messages', 'erp_contract_payment_slots', 'notes']);
  });

  it('черновики карточек в покрытие не входят — они не повод торопить синк', async () => {
    const exec = fakeExec({ tables: ['card_drafts', 'chat_messages'] });
    const coverage = await countQueueCoverage(exec, { now: 1_000_000 });
    expect(Object.keys(coverage)).toEqual(['chat_messages']);
  });

  it('телеметрия ui.* в журнале действий застрявшей не считается', async () => {
    const exec = fakeExec({ tables: ['audit_log'] });
    await countQueueCoverage(exec, { now: 1_000_000 });
    const auditQuery = exec.queries.find((q) => q.includes('"audit_log"') && q.includes('stuckCount'));
    expect(auditQuery).toContain("action NOT LIKE 'ui.%'");
  });

  it('таблица без колонки deleted_at считается целиком — запрос не падает', async () => {
    const exec = fakeExec({
      tables: ['some_table'],
      rows: { some_table: { pendingCount: 2, errorCount: 0, stuckCount: 1, oldestPendingAt: 5 } },
      withoutDeletedAt: ['some_table'],
    });

    const coverage = await countQueueCoverage(exec, { now: 1_000_000 });

    expect(coverage.some_table?.stuckCount).toBe(1);
  });

  it('упавшая таблица не роняет всё покрытие — счётчик врёт меньше, чем падает снимок', async () => {
    const exec = fakeExec({ tables: ['broken_table'] });
    exec.get = async () => {
      throw new Error('no such table: broken_table');
    };
    const coverage = await countQueueCoverage(exec, { now: 1_000_000 });
    expect(coverage.broken_table).toBeUndefined();
  });
});
