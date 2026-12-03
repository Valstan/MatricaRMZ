import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Одна авария PostgreSQL — одно событие.
 *
 * Промт КАРМАНА #915: 03.12.2026 база на секунду перестала отвечать, и под
 * обрыв попали ДВА фоновых воркера сразу («ai chat direct worker tick failed»
 * и «users mirror publish failed»). Обе строки ушли в ленту владельца и в
 * корзину промтов как две разные «критичные ошибки сервера» — хотя это был
 * один и тот же обрыв связи.
 *
 * Правила:
 *  - строка с признаком обрыва связи не заводит своё событие (событие одно
 *    на окно, с числом отказов и причиной);
 *  - серьёзность — по факту: база отвечает ⇒ отказ прошёл сам (warn, в корзину
 *    промтов не идёт), не отвечает ⇒ база лежит (error, доходит до владельца);
 *  - ошибка запроса (нет колонки, невалидный UUID) обрывом не считается и
 *    остаётся прежним событием.
 */
const ingested: Array<Record<string, unknown>> = [];

vi.mock('../services/criticalEventsService.js', () => ({
  ingestServerCriticalEvent: vi.fn((args: Record<string, unknown>) => {
    ingested.push(args);
  }),
  ingestServerLogForCriticalEvent: vi.fn((args: Record<string, unknown>) => {
    ingested.push(args);
  }),
}));

const notice = await import('../services/dbConnectivityNotice.js');
const guard = await import('../services/dbConnectivityGuard.js');
const logger = await import('../utils/logger.js');

/** Тот самый обрыв из инцидента: pg-pool не успел открыть соединение. */
function connectionTimeoutError(query = 'select 1'): Error {
  return new Error(`Failed query: ${query}`, {
    cause: new Error('Connection terminated due to connection timeout'),
  });
}

describe('обрыв связи с БД не заводит своё событие', () => {
  beforeEach(() => {
    ingested.length = 0;
    notice.resetDbConnectivityFailures();
    guard.resetDbConnectivityGuard();
  });

  it('строка фонового воркера с обрывом не попадает в ленту тревог', () => {
    logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError()));
    expect(ingested).toHaveLength(0);
    expect(notice.listPendingDbConnectivityFailures()).toHaveLength(1);
  });

  it('причина обрыва видна в счётчике — разбор не гаснет', () => {
    logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError()));
    const pending = notice.listPendingDbConnectivityFailures();
    expect(pending[0]?.detail).toContain('Connection terminated due to connection timeout');
    expect(pending[0]?.scope).toBe('users mirror publish failed');
  });

  it('ошибка запроса остаётся прежним событием — дефект кода виден', () => {
    logger.logError('users mirror publish failed', logger.describeError(new Error('column "contract_id" does not exist')));
    expect(ingested).toHaveLength(1);
    expect(notice.listPendingDbConnectivityFailures()).toHaveLength(0);
  });
});

describe('сторож недоступности PostgreSQL', () => {
  beforeEach(() => {
    ingested.length = 0;
    notice.resetDbConnectivityFailures();
    guard.resetDbConnectivityGuard();
  });

  it('без отказов и при живой базе события нет', async () => {
    const res = await guard.runDbConnectivityGuardOnce({ probe: async () => true });
    expect(res).toEqual({ raised: 0, total: 0, reachable: true });
    expect(ingested).toHaveLength(0);
  });

  it('десять отказов из двух подсистем — одно событие, а не десять', async () => {
    for (let i = 0; i < 5; i += 1) {
      logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError('insert into users_sync_outbox')));
      logger.logError('ai chat direct worker tick failed', logger.describeError(connectionTimeoutError('select id from entity_types')));
    }

    const res = await guard.runDbConnectivityGuardOnce({ probe: async () => true });
    expect(res.raised).toBe(1);
    expect(res.total).toBe(10);
    expect(ingested).toHaveLength(1);

    const event = ingested[0];
    expect(event?.eventCode).toBe('server.db.connection_lost');
    expect(event?.severity).toBe('warn');
    expect(String(event?.humanMessage)).toContain('10');
    expect(String(event?.humanMessage)).toContain('Connection terminated due to connection timeout');
    expect(String(event?.humanMessage)).toContain('users mirror publish failed');
    expect(String(event?.humanMessage)).toContain('ai chat direct worker tick failed');
  });

  it('база не отвечает — событие error (доходит до владельца)', async () => {
    logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError()));
    const res = await guard.runDbConnectivityGuardOnce({ probe: async () => false });
    expect(res.raised).toBe(1);
    expect(res.reachable).toBe(false);
    expect(ingested[0]?.severity).toBe('error');
  });

  it('база лежит — тревога одна на окно, а не каждую минуту', async () => {
    const first = await guard.runDbConnectivityGuardOnce({ probe: async () => false });
    expect(first.raised).toBe(1);
    const second = await guard.runDbConnectivityGuardOnce({ probe: async () => false });
    expect(second.raised).toBe(0);
    expect(ingested).toHaveLength(1);
  });

  it('после прохода счётчики обнулены: следующий отказ — новое событие', async () => {
    logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError()));
    await guard.runDbConnectivityGuardOnce({ probe: async () => true });
    expect(notice.listPendingDbConnectivityFailures()).toHaveLength(0);

    const empty = await guard.runDbConnectivityGuardOnce({ probe: async () => true });
    expect(empty).toEqual({ raised: 0, total: 0, reachable: true });

    logger.logError('users mirror publish failed', logger.describeError(connectionTimeoutError()));
    const again = await guard.runDbConnectivityGuardOnce({ probe: async () => true });
    expect(again).toEqual({ raised: 1, total: 1, reachable: true });
    expect(ingested).toHaveLength(2);
  });
});
