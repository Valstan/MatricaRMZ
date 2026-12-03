// Сторож отчёта AI-анализа (промт КАРМАНА #879, отчёт от 02.12.2026 18:00).
//
// Что было не так с отчётом:
//  1) он обвинял сам себя — собственное событие `server.ai_log_analysis.report`
//     попадало в окно разбора и становилось находкой №1;
//  2) группировать серверные ошибки было НЕЧЕМ: в сводке был только счётчик, а
//     хвост журнала на проде недоступен (журнал ведёт systemd, а не файл);
//  3) отказы доступа были числом («9 отказов») без ролей и прав;
//  4) события уровня info (в т.ч. разрешённое владельцем «логин на двух машинах»)
//     выдавались за проблему;
//  5) текст события обрывался на полуслове («Рекомендация: Выясни»).
import { describe, expect, it } from 'vitest';

import {
  buildReportMessage,
  errorSignature,
  foldCriticalEventsByCode,
  groupAuthzDenials,
  groupInfoEvents,
  groupServerErrorsBySignature,
  REPORT_EVENT_CODE,
} from '../services/ai/logAnalysisAgentService.js';

const HOUR = 3_600_000;
const untilMs = 1_788_000_000_000;
const sinceMs = untilMs - 12 * HOUR;

type Ev = Parameters<typeof groupServerErrorsBySignature>[0][number];

const event = (over: Partial<Ev> = {}): Ev =>
  ({
    id: 'evt',
    createdAt: untilMs - HOUR,
    source: 'server',
    severity: 'error',
    category: 'backend',
    eventCode: 'server.general.error',
    title: 'Критичная ошибка сервера',
    humanMessage: 'Критичная ошибка сервера: что-то сломалось',
    aiDetails: '{}',
    username: null,
    clientId: null,
    fingerprint: 'f',
    ...over,
  }) as unknown as Ev;

/** Запись серверной ошибки с текстом ошибки в метаданных (как пишет `logError`). */
const serverError = (error: string, over: Partial<Ev> = {}): Ev =>
  event({
    aiDetails: JSON.stringify({ source: 'server', level: 'error', message: 'backend failed', metadata: { error } }),
    ...over,
  });

describe('errorSignature — по подписи разные записи одной причины сходятся', () => {
  it('номера и id не делают каждую запись отдельной причиной', () => {
    expect(errorSignature('column "contract_id" does not exist')).toBe('column "contract_id" does not exist');
    expect(errorSignature('ошибка в строке 42')).toBe('ошибка в строке #');
  });

  it('uuid и номера нормализуются', () => {
    const a = errorSignature('Failed query: INSERT 550e8400-e29b-41d4-a716-446655440000 into t');
    const b = errorSignature('Failed query: INSERT 660e8400-e29b-41d4-a716-446655440000 into t');
    expect(a).toBe(b);
  });

  it('отказ пула узнаётся по причине', () => {
    expect(errorSignature('Error: 503 {"error":"no_free_accounts","reason":"pool_empty"}')).toContain('pool_empty');
  });
});

describe('группировка серверных ошибок — доминирующая причина видна в сводке', () => {
  it('185 записей одной причины становятся одной группой с числом', () => {
    const events = Array.from({ length: 185 }, (_, i) =>
      serverError('column "contract_id" does not exist', { createdAt: untilMs - i * 60_000 }),
    );
    const groups = groupServerErrorsBySignature(events, sinceMs, untilMs);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.count).toBe(185);
    expect(groups[0]?.signature).toContain('contract_id');
  });

  it('группы отсортированы по убыванию — первая и есть доминирующая', () => {
    const events = [
      ...Array.from({ length: 3 }, (_, i) => serverError('ошибка A', { createdAt: untilMs - i * 60_000 })),
      ...Array.from({ length: 9 }, (_, i) => serverError('ошибка B', { createdAt: untilMs - i * 60_000 })),
    ];
    const groups = groupServerErrorsBySignature(events, sinceMs, untilMs);
    expect(groups[0]).toMatchObject({ count: 9 });
    expect(groups[0]?.signature).toContain('ошибка B');
  });

  it('подсистема (адрес запроса) названа, когда она известна', () => {
    const events = [
      event({
        eventCode: 'server.sync.error',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'push failed',
          metadata: { error: 'column "contract_id" does not exist', component: 'sync' },
        }),
      }),
    ];
    const groups = groupServerErrorsBySignature(events, sinceMs, untilMs);
    expect(groups[0]?.component).toBe('sync');
    expect(groups[0]?.example).toContain('contract_id');
  });

  it('собственные записи отчёта в разбор не попадают', () => {
    const events = [
      event({ eventCode: REPORT_EVENT_CODE, severity: 'fatal', aiDetails: JSON.stringify({ message: 'отчёт' }) }),
      serverError('ошибка A'),
    ];
    const groups = groupServerErrorsBySignature(events, sinceMs, untilMs);
    expect(groups.some((g) => g.signature.includes('отчёт'))).toBe(false);
    const fold = foldCriticalEventsByCode(events, sinceMs, untilMs);
    expect(fold.some((f) => f.eventCode === REPORT_EVENT_CODE)).toBe(false);
  });

  it('события уровня warn и info в ошибки не попадают', () => {
    const events = [
      serverError('ошибка A'),
      serverError('ошибка B', { severity: 'warn' }),
      event({ severity: 'info', eventCode: 'auth.multi_machine_login' }),
    ];
    const groups = groupServerErrorsBySignature(events, sinceMs, untilMs);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.count).toBe(1);
  });
});

describe('отказы доступа — роли и права, а не только число', () => {
  it('группируются по роли, праву и адресу', () => {
    const events = [
      event({
        eventCode: 'server.authz.denied',
        severity: 'warn',
        aiDetails: JSON.stringify({
          source: 'rest',
          login: 'oper1',
          role: 'storekeeper',
          permCode: 'admin.users.manage',
          endpoint: '/admin/masterdata/employees/dedupe/analyze',
        }),
      }),
      event({
        eventCode: 'server.authz.denied',
        severity: 'warn',
        createdAt: untilMs - 2 * HOUR,
        aiDetails: JSON.stringify({
          source: 'rest',
          login: 'oper2',
          role: 'storekeeper',
          permCode: 'admin.users.manage',
          endpoint: '/admin/masterdata/employees/dedupe/analyze',
        }),
      }),
    ];
    const groups = groupAuthzDenials(events, sinceMs, untilMs);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ role: 'storekeeper', permCode: 'admin.users.manage', count: 2 });
    expect(groups[0]?.logins).toEqual(['oper1', 'oper2']);
  });
});

describe('события уровня info — сведения, а не инциденты', () => {
  it('логин на двух машинах помечен как разрешённое владельцем состояние', () => {
    const events = [
      event({ severity: 'info', eventCode: 'auth.multi_machine_login' }),
      event({ severity: 'info', eventCode: 'auth.multi_machine_login', createdAt: untilMs - HOUR }),
    ];
    const groups = groupInfoEvents(events, sinceMs, untilMs);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.count).toBe(2);
    expect(groups[0]?.note).toMatch(/разрешённое владельцем/i);
  });
});

describe('текст события не обрывается на полуслове', () => {
  it('находки вставляются целиком, а не по обрезке', () => {
    const findings = Array.from({ length: 10 }, (_, i) => ({
      what: `находка номер ${i + 1} с довольно длинным описанием, чтобы занять место в тексте события`,
      why: 'потому что это важно для владельца',
      recommendation: 'сделать вот это и проверить результат',
    }));
    const message = buildReportMessage('Сводка за окно', findings);
    expect(message.length).toBeLessThanOrEqual(2000);
    // Ни одна находка не должна кончиться наполовину: последняя строка —
    // либо целая находка, либо честная сноска про остальные.
    expect(message).toMatch(/…и ещё \d+ находок|^\d+\. /m);
    expect(message).not.toMatch(/находка номер \d+ с довольно длинным описанием, чтобы занять место в тексте события\.\.\.$/m);
  });

  it('хвостовая сноска называет, сколько находок не влезло', () => {
    const findings = Array.from({ length: 10 }, (_, i) => ({
      what: `находка ${i + 1} `.repeat(30),
    }));
    const message = buildReportMessage('Сводка', findings);
    expect(message).toMatch(/…и ещё \d+ находок — полный отчёт в подробностях события\./);
    expect(message.length).toBeLessThanOrEqual(2000);
  });

  it('короткий отчёт остаётся целиком', () => {
    const message = buildReportMessage('Всё спокойно', [{ what: 'мелочь', why: 'не страшно' }]);
    expect(message).toContain('Всё спокойно');
    expect(message).toContain('1. мелочь');
    expect(message).not.toContain('…и ещё');
  });
});
