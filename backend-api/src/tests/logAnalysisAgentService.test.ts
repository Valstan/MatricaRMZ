import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { fakeReport, ingestSpy, captured, events } = vi.hoisted(() => ({
  fakeReport: { value: null as null | Record<string, unknown> },
  ingestSpy: vi.fn(),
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
  ingestServerCriticalEvent: ingestSpy,
  listCriticalEvents: vi.fn(() => events.list),
}));

import { REPORT_EVENT_CODE, runLogAnalysisOnce } from '../services/ai/logAnalysisAgentService.js';

const originalLogsDir = process.env.MATRICA_LOGS_DIR;
let tmp = '';

beforeEach(async () => {
  ingestSpy.mockReset();
  captured.calls = [];
  events.list = [];
  fakeReport.value = null;
  tmp = await mkdtemp(join(tmpdir(), 'matricarmz-log-analysis-'));
  process.env.MATRICA_LOGS_DIR = tmp;
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
  else process.env.MATRICA_LOGS_DIR = originalLogsDir;
});

describe('logAnalysisAgentService.runLogAnalysisOnce', () => {
  it('does not emit critical event when severity is ok', async () => {
    fakeReport.value = {
      severity: 'ok',
      summary: 'Всё спокойно',
      findings: [],
      suggested_actions: [],
    };
    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.emitted).toBe(false);
      expect(res.report.severity).toBe('ok');
    }
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it('emits a "warn" critical event with proper eventCode and category', async () => {
    fakeReport.value = {
      severity: 'warn',
      summary: 'Растёт лаг sync pipeline',
      findings: [
        { what: 'indexToProjectionLag вырос до 500', why: 'клиенты получают устаревшие данные', recommendation: 'перезапустить projection worker' },
      ],
      suggested_actions: ['systemctl restart matricarmz-backend-primary'],
    };
    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.emitted).toBe(true);
    expect(ingestSpy).toHaveBeenCalledOnce();
    const call = ingestSpy.mock.calls[0]![0];
    expect(call.eventCode).toBe('server.ai_log_analysis.report');
    expect(call.severity).toBe('warn');
    expect(call.category).toBe('backend');
    expect(call.title).toMatch(/Предупреждение/i);
    expect(call.humanMessage).toContain('Растёт лаг');
    expect(call.humanMessage).toContain('indexToProjectionLag');
    const details = call.aiDetails as { source: string; findings: unknown[] };
    expect(details.source).toBe('ai_log_analysis');
    expect(Array.isArray(details.findings)).toBe(true);
  });

  it('escalates critical severity to fatal in the emitted event', async () => {
    fakeReport.value = {
      severity: 'critical',
      summary: 'База упала, операции теряются',
      findings: [{ what: 'pg connection refused' }],
    };
    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.emitted).toBe(true);
    expect(ingestSpy).toHaveBeenCalledOnce();
    const call = ingestSpy.mock.calls[0]![0];
    expect(call.severity).toBe('fatal');
    expect(call.title).toMatch(/Критика/i);
  });

  it('returns ok:false when model returns null', async () => {
    fakeReport.value = null;
    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Модель/);
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it('coerces unknown severity into warn but still emits an event', async () => {
    fakeReport.value = { severity: 'mystery', summary: 'странное' } as any;
    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.report.severity).toBe('warn');
      expect(res.emitted).toBe(true);
    }
    expect(ingestSpy).toHaveBeenCalledOnce();
  });
});

/**
 * Отчёт не должен обвинять сам себя (промт КАРМАНА #879).
 *
 * Собственное событие отчёта попадало в его же окно разбора и становилось
 * находкой №1 («AI-анализ сам зафиксировал критику в логах сервера… подтверждает
 * деградацию backend») — и раздувало счёт событий.
 */
describe('отчёт AI-анализа не обвиняет сам себя', () => {
  const reportEvent = (createdAt: number) => ({
    id: 'own-report',
    createdAt,
    source: 'server',
    severity: 'fatal',
    category: 'backend',
    eventCode: REPORT_EVENT_CODE,
    title: 'Критика в логах сервера (AI-анализ)',
    humanMessage: 'прошлый отчёт',
    aiDetails: JSON.stringify({ source: 'ai_log_analysis' }),
    username: null,
    clientId: null,
    fingerprint: 'own',
  });

  it('свои записи не попадают ни в счёт, ни в разбивку по кодам', async () => {
    events.list = [reportEvent(Date.now() - 60_000)];
    fakeReport.value = { severity: 'warn', summary: 'ок', findings: [] };

    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);

    const payload = JSON.parse(captured.calls[0]!.user.slice(captured.calls[0]!.user.indexOf('\n') + 1));
    expect(payload.criticalEvents.count).toBe(0);
    expect(payload.criticalEvents.byCode).toEqual([]);
    expect(payload.criticalEvents.top).toEqual([]);
  });

  it('чужие события в счёт попадают — исключение не съедает окно', async () => {
    events.list = [
      reportEvent(Date.now() - 60_000),
      {
        id: 'real',
        createdAt: Date.now() - 120_000,
        source: 'server',
        severity: 'error',
        category: 'backend',
        eventCode: 'server.general.error',
        title: 'Критичная ошибка сервера',
        humanMessage: 'ошибка',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'backend failed',
          metadata: { error: 'column "contract_id" does not exist' },
        }),
        username: null,
        clientId: null,
        fingerprint: 'real',
      },
    ];
    fakeReport.value = { severity: 'warn', summary: 'ок', findings: [] };

    const res = await runLogAnalysisOnce({ lookbackHours: 12 });
    expect(res.ok).toBe(true);

    const payload = JSON.parse(captured.calls[0]!.user.slice(captured.calls[0]!.user.indexOf('\n') + 1));
    expect(payload.criticalEvents.count).toBe(1);
    // Доминирующая причина видна в сводке — по подписи исключения.
    expect(payload.criticalEvents.errorGroups[0]?.signature).toContain('contract_id');
    expect(payload.criticalEvents.errorGroups[0]?.count).toBe(1);
  });
});
