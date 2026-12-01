/**
 * Промт КАРМАНА #429: правила самого бюджета строк — скользящее окно, поток,
 * агрегат по аккаунту (подмена `client_id` не должна обходить гейт) и возврат
 * расхода, если строка в журнал не попала.
 *
 * Маршрутный тест (`backend-api/src/routes/ledger.pushBudget.test.ts`) держит
 * проверку на публичном маршруте; здесь — правила счётчика, которые иначе
 * пришлось бы читать глазами.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  auditRows: [] as Array<Record<string, unknown>>,
}));

// База — подмена: пишем только след отказа в журнал действий.
// Путь до БД из `services/sync/` — на два уровня вверх (как в самом модуле).
vi.mock('../../database/db.js', () => ({
  db: {
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        h.auditRows.push(values);
        return values;
      },
    }),
  },
  pool: {},
}));

import {
  PushBudgetExceededError,
  buildPushBudgetPlan,
  readPushBudgetConfig,
  reservePushRows,
  resetPushBudgetState,
} from './pushBudgetService.js';

const ACTOR = { id: 'u-1', username: 'oper', role: 'operator' };

let now = 1_700_000_000_000;

beforeEach(() => {
  now = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  h.auditRows = [];
  resetPushBudgetState();
  process.env.MATRICA_PUSH_ROW_BUDGET = '100';
  process.env.MATRICA_PUSH_BUDGET_WINDOW_MS = '3600000';
  process.env.MATRICA_PUSH_ROWS_PER_MINUTE = '1000';
  process.env.MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER = '4';
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.MATRICA_PUSH_ROW_BUDGET;
  delete process.env.MATRICA_PUSH_BUDGET_WINDOW_MS;
  delete process.env.MATRICA_PUSH_ROWS_PER_MINUTE;
  delete process.env.MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER;
});

describe('бюджет строк push', () => {
  it('без client_id считаем по аккаунту — молча пропускать push нельзя', () => {
    const plan = buildPushBudgetPlan(null, ACTOR);
    expect(plan.targets).toHaveLength(1);
    expect(plan.targets[0]!.scope).toBe('actor');
    expect(plan.targets[0]!.value).toBe(ACTOR.id);
  });

  it('с client_id считаем по машине и дополнительно по агрегату аккаунта', () => {
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    expect(plan.targets.map((t) => `${t.scope}:${t.limitKind}`)).toEqual(['client:client', 'actor:actor']);
  });

  it('расход вне окна не считается: окно скользящее', async () => {
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    await reservePushRows(plan, 60);

    // Через два часа прежний расход вне окна.
    now += 2 * 60 * 60_000;
    await expect(reservePushRows(plan, 60)).resolves.toBeTruthy();
  });

  it('в окне расход копится: 60 + 60 > 100 — отказ', async () => {
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    await reservePushRows(plan, 60);
    await expect(reservePushRows(plan, 60)).rejects.toBeInstanceOf(PushBudgetExceededError);
  });

  it('отказ несёт остаток и время обновления окна', async () => {
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    await reservePushRows(plan, 100);
    const err = await reservePushRows(plan, 1).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(PushBudgetExceededError);
    const detail = (err as PushBudgetExceededError).detail;
    expect(detail.reason).toBe('window_budget');
    expect(detail.used).toBe(100);
    expect(detail.remaining).toBe(0);
    expect(detail.requested).toBe(1);
    expect(detail.window_reset_at).toBe(now + 3_600_000);
    expect(detail.retry_after_ms).toBe(3_600_000);
    // Отказ виден в журнале действий.
    expect(h.auditRows).toHaveLength(1);
    expect(h.auditRows[0]!.action).toBe('sync.push_budget_exhausted');
  });

  it('подмена client_id не обходит бюджет: агрегат по аккаунту', async () => {
    // Бюджет клиента — 100 строк, агрегат аккаунта — 400 (×4). Свои слоты у машин
    // свои, но общий счёт по аккаунту не даёт набить журнал подменой client_id.
    await reservePushRows(buildPushBudgetPlan('PC-A', ACTOR), 100);
    await reservePushRows(buildPushBudgetPlan('PC-B', ACTOR), 100);
    await reservePushRows(buildPushBudgetPlan('PC-C', ACTOR), 100);
    await reservePushRows(buildPushBudgetPlan('PC-D', ACTOR), 100);

    const err = await reservePushRows(buildPushBudgetPlan('PC-E', ACTOR), 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushBudgetExceededError);
    const detail = (err as PushBudgetExceededError).detail;
    expect(detail.scope).toBe('actor');
    expect(detail.limit).toBe(400);
    expect(detail.used).toBe(400);
  });

  it('поток (строк в минуту) ограничивает отдельно от окна', async () => {
    process.env.MATRICA_PUSH_ROWS_PER_MINUTE = '10';
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    await reservePushRows(plan, 10);
    const err = await reservePushRows(plan, 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PushBudgetExceededError);
    expect((err as PushBudgetExceededError).detail.reason).toBe('rate_limit');
  });

  it('возврат расхода: строка не попала в журнал — бюджет возвращается', async () => {
    const plan = buildPushBudgetPlan('PC-1', ACTOR);
    const reservation = await reservePushRows(plan, 100);
    reservation.refund();
    await expect(reservePushRows(plan, 100)).resolves.toBeTruthy();
  });

  it('потолки читаются из окружения, а не из кода', () => {
    process.env.MATRICA_PUSH_ROW_BUDGET = '777';
    process.env.MATRICA_PUSH_BUDGET_WINDOW_MS = '60000';
    process.env.MATRICA_PUSH_ROWS_PER_MINUTE = '55';
    const cfg = readPushBudgetConfig();
    expect(cfg.rowBudget).toBe(777);
    expect(cfg.windowMs).toBe(60_000);
    expect(cfg.rowsPerMinute).toBe(55);
  });
});
