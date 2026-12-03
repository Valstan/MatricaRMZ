// Отчёт ИИ-анализа называет ТАБЛИЦУ упавшего запроса (промт КАРМАНА #1095).
//
// Что было не так с отчётом от 03.12.2026 18:01 МСК: доминирующая группа —
// падения SELECT'а складских движений — была названа «erp_engine_inventory_lines».
// На самом деле запрос был к `erp_reg_stock_movements` (в тексте есть
// `movement_type`, `qty`, `prev_hash` — таких колонок у `erp_engine_inventory_lines`
// нет). Таблицу модель УГАДАЛА по слову `engine_id` в запросе.
//
// Цена угадывания: владельцу уходит проверка «сверь колонки
// `erp_engine_inventory_lines`» — а падала другая таблица; и разбор инцидента
// (#1087) уехал не туда (неверное имя таблицы осталось в handoff).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { fakeReport, captured, events } = vi.hoisted(() => ({
  fakeReport: { value: null as null | Record<string, unknown> },
  captured: { calls: [] as Array<{ system: string; user: string }> },
  events: { list: [] as Array<Record<string, unknown>> },
}));

vi.mock('../database/db.js', () => ({
  pool: { query: vi.fn(async () => ({ rows: [] })) },
  db: {},
}));

vi.mock('../services/diagnosticsSyncPipelineService.js', () => ({
  getSyncPipelineHealth: vi.fn(async () => ({
    ok: true,
    generatedAt: Date.now(),
    status: 'ok',
    seq: { ledgerLastSeq: 1, indexMaxSeq: 1, projectionMaxSeq: 1, ledgerToIndexLag: 0, indexToProjectionLag: 0 },
    tables: {},
    botPoll: {},
    skippedRows24h: { dependency: 0, dependencyAttempts: 0, conflict: 0, byTable: {} },
    reasons: [],
  })),
}));

vi.mock('../services/ai/llmProvider.js', () => ({
  callLlmJson: vi.fn(async (args: { system: string; user: string }) => {
    captured.calls.push({ system: args.system, user: args.user });
    return fakeReport.value;
  }),
  isLlmMisconfigured: () => false,
}));

vi.mock('../services/criticalEventsService.js', () => ({
  ingestServerCriticalEvent: vi.fn(),
  listCriticalEvents: vi.fn(() => events.list),
}));

import { parseFailingQuery } from '../services/ai/failingQuery.js';
import { runLogAnalysisOnce } from '../services/ai/logAnalysisAgentService.js';

/** Тот самый текст ошибки из журнала прод-бэкенда (03.12.2026, 03:00–06:00 UTC). */
const MOVEMENTS_SELECT =
  'Error: Failed query: select "erp_reg_stock_movements"."id", ' +
  '"erp_reg_stock_movements"."nomenclature_id", "erp_reg_stock_movements"."warehouse_location_id", ' +
  '"erp_reg_stock_movements"."document_header_id", "erp_reg_stock_movements"."movement_type", ' +
  '"erp_reg_stock_movements"."qty", "erp_reg_stock_movements"."direction", ' +
  '"erp_reg_stock_movements"."engine_id", "erp_reg_stock_movements"."counterparty_id", ' +
  '"erp_reg_stock_movements"."contract_id", "erp_reg_stock_movements"."reason", ' +
  '"erp_reg_stock_movements"."performed_at", "erp_reg_stock_movements"."performed_by", ' +
  '"erp_reg_stock_movements"."prev_hash", "erp_reg_stock_movements"."self_hash", ' +
  '"erp_reg_stock_movements"."created_at" from "erp_reg_stock_movements" ' +
  'order by "erp_reg_stock_movements"."performed_at" desc\nparams: ';

const originalLogsDir = process.env.MATRICA_LOGS_DIR;
let tmp = '';

beforeEach(async () => {
  captured.calls = [];
  events.list = [];
  fakeReport.value = null;
  tmp = await mkdtemp(join(tmpdir(), 'matricarmz-failing-query-'));
  process.env.MATRICA_LOGS_DIR = tmp;
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
  else process.env.MATRICA_LOGS_DIR = originalLogsDir;
});

describe('разбор упавшего запроса', () => {
  it('таблица берётся из текста запроса, а не угадывается', () => {
    const parsed = parseFailingQuery(MOVEMENTS_SELECT);
    expect(parsed.table).toBe('erp_reg_stock_movements');
    expect(parsed.operation).toBe('select');
  });

  it('недостающая колонка берётся из причины (её называет PostgreSQL)', () => {
    const parsed = parseFailingQuery([
      MOVEMENTS_SELECT,
      'Error: column "erp_reg_stock_movements"."prev_hash" does not exist',
    ]);
    expect(parsed.missingColumn).toBe('prev_hash');
    expect(parsed.table).toBe('erp_reg_stock_movements');
  });

  it('колонка без имени таблицы тоже узнаётся', () => {
    const parsed = parseFailingQuery('Error: column "nomenclature_id" does not exist');
    expect(parsed.missingColumn).toBe('nomenclature_id');
  });

  it('таблица из insert/update/delete тоже читается', () => {
    expect(parseFailingQuery('Failed query: insert into "erp_production_program_rows" ...').table).toBe(
      'erp_production_program_rows',
    );
    expect(parseFailingQuery('Failed query: update "users" set "login" = $1').table).toBe('users');
    expect(parseFailingQuery('Failed query: delete from "card_drafts" where ...').table).toBe('card_drafts');
  });
});

describe('отчёт анализа получает настоящую таблицу', () => {
  it('в сводке, которую видит модель, таблица названа верно', async () => {
    events.list = [
      {
        id: 'movements',
        createdAt: Date.now() - 60_000,
        source: 'server',
        severity: 'error',
        category: 'backend',
        eventCode: 'server.general.error',
        title: 'Критичная ошибка сервера',
        humanMessage: 'Критичная ошибка сервера: Failed query',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'backend failed',
          metadata: {
            error: MOVEMENTS_SELECT,
            cause: 'Error: column "erp_reg_stock_movements"."prev_hash" does not exist',
          },
        }),
        username: null,
        clientId: null,
        fingerprint: 'movements',
      },
    ];
    fakeReport.value = { severity: 'warn', summary: 'ок', findings: [] };

    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);

    const payload = JSON.parse(captured.calls[0]!.user.slice(captured.calls[0]!.user.indexOf('\n') + 1));
    const group = payload.criticalEvents.errorGroups[0];
    expect(group.table).toBe('erp_reg_stock_movements');
    expect(group.missingColumn).toBe('prev_hash');
    // Название таблицы, которого в разборе нет, в сводку не попадает.
    expect(JSON.stringify(payload)).not.toContain('erp_engine_inventory_lines');
  });

  it('промт запрещает угадывать таблицу', async () => {
    events.list = [];
    fakeReport.value = { severity: 'ok', summary: 'ок', findings: [] };
    await runLogAnalysisOnce({ lookbackHours: 12 });
    const system = captured.calls[0]!.system;
    expect(system).toContain('table');
    expect(system).toMatch(/не угадывай таблицу/i);
  });
});
