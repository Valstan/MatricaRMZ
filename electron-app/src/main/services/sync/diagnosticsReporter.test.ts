/**
 * Снимок диагностики клиента — что сервер о машине знает.
 *
 * Инцидент 25.11.2026 (Android-машина `android-f54d96db…`): 622 строки
 * `erp_engine_inventory_lines` висели в pending больше часа, а сервер их не
 * видел — в снимке клиента было только 5 таблиц, и строк списка деталей среди
 * них не было. Ни автолечение, ни сверка не могли понять, что машина застряла.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SqlExecutor } from '../../database/sqlExecutor.js';
import { buildDiagnosticsSnapshot, sendDiagnosticsSnapshot } from './diagnosticsReporter.js';

// Факты о машине: без них отчёт администратору врёт (инцидент 02.12.2026, PC51 —
// промт КАРМАНА #631: авто-аларм печатал «последний успешный синк: не было», хотя
// снимок этого времени не нёс).
//
// Время начала пересборки — тоже факт о машине: машина знает его точно, а сервер
// вынужден угадывать по откату курсора pull'а и узнаёт с опозданием до 10 минут. На
// этом опоздании класс «ложная тревога о застрявшей очереди» и жил (промт КАРМАНА
// #687, PC79).
const facts = vi.hoisted(() => ({ rebuildStartedAt: Date.now() - 60_000 }));
const logMessageMock = vi.hoisted(() => vi.fn(async (..._args: any[]) => {}));

vi.mock('../logService.js', () => ({
  logMessage: (...args: any[]) => logMessageMock(...args),
}));

vi.mock('../settingsStore.js', () => ({
  SettingsKey: {
    DiagnosticsLastSentAt: 'diagnostics.lastSentAt',
    LastSuccessfulSyncAt: 'sync.lastSuccessfulSyncAt',
    LastSyncFailureReason: 'sync.lastFailureReason',
    RebuildStartedAt: 'sync.rebuild.startedAt',
  },
  settingsGetNumber: vi.fn(async (_db: unknown, key: string) => {
    if (key === 'sync.lastSuccessfulSyncAt') return 1_700_000_000_000;
    if (key === 'sync.rebuild.startedAt') return facts.rebuildStartedAt;
    return 0;
  }),
  settingsGetString: vi.fn(async (_db: unknown, key: string) =>
    key === 'sync.lastFailureReason' ? 'нужна сеть: сервер не отвечает' : null,
  ),
  settingsSetNumber: vi.fn(async () => {}),
}));

vi.mock('../syncHost.js', () => ({
  getSyncHost: () => ({ appVersion: () => '3.152.0' }),
}));

const emptyRow = {
  count: 0,
  maxUpdatedAt: null,
  sumUpdatedAt: null,
  pendingCount: 0,
  errorCount: 0,
  stuckCount: 0,
  oldestPendingAt: null,
};

function makeDb() {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => [emptyRow]),
        })),
        limit: vi.fn(async () => [emptyRow]),
      })),
    })),
  } as never;
}

/**
 * Исполнитель сырого SQL по локальной реплике: отдаёт список таблиц очереди и счёт
 * застрявших строк по каждой.
 */
function makeExec(opts: { tables: string[]; stuck?: Record<string, number> }): SqlExecutor {
  return {
    async all(_sql: string) {
      return opts.tables.map((name) => ({ name })) as never;
    },
    async get(sql: string) {
      const table = /FROM "([^"]+)"/.exec(sql)?.[1] ?? '';
      const stuck = opts.stuck?.[table] ?? 0;
      return {
        pendingCount: stuck,
        errorCount: 0,
        stuckCount: stuck,
        oldestPendingAt: stuck > 0 ? 1_700_000_000_000 : null,
      } as never;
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

describe('снимок диагностики клиента', () => {
  it('в снимке есть таблица строк списка деталей — иначе класс не виден серверу', async () => {
    const snapshot = await buildDiagnosticsSnapshot(makeDb());
    const tables = snapshot.tables as Record<string, any>;
    expect(Object.keys(tables)).toContain('erp_engine_inventory_lines');
    expect(tables.erp_engine_inventory_lines).toMatchObject({
      pendingCount: expect.any(Number),
      stuckCount: expect.any(Number),
    });
  });

  it('остальные таблицы снимка на месте — правило не разъехалось', async () => {
    const snapshot = await buildDiagnosticsSnapshot(makeDb());
    const tables = snapshot.tables as Record<string, any>;
    for (const name of ['entity_types', 'entities', 'attribute_defs', 'attribute_values', 'operations']) {
      expect(Object.keys(tables)).toContain(name);
    }
  });

  it('журнал действий в снимке есть — иначе его очередь не видит ни сервер, ни автолечение', async () => {
    // Инцидент 26.11.2026 (PC20): три строки `audit_log` висели двое суток, тревога
    // дошла только потому, что оператор жал кнопку. Таблицы не было в снимке.
    const snapshot = await buildDiagnosticsSnapshot(makeDb());
    const tables = snapshot.tables as Record<string, any>;
    expect(Object.keys(tables)).toContain('audit_log');
    expect(tables.audit_log).toMatchObject({
      pendingCount: expect.any(Number),
      stuckCount: expect.any(Number),
    });
  });

  // Промт КАРМАНА #1164 (04.12.2026, машина `COMPUTER`): сервер отверг этой машине
  // 2 строки `erp_contract_payment_slots`, а тревога показала только `audit_log: 1` —
  // таблицы отказа в снимке не было, и разбор уводил не туда. Снимок должен видеть
  // ту же очередь, что и проба очереди на машине.
  it('снимок видит застрявшие строки в таблицах, которых в нём раньше не было', async () => {
    const snapshot = await buildDiagnosticsSnapshot(
      makeDb(),
      makeExec({ tables: ['audit_log', 'erp_contract_payment_slots', 'notes'], stuck: { erp_contract_payment_slots: 2 } }),
    );
    const tables = snapshot.tables as Record<string, any>;
    expect(tables.erp_contract_payment_slots).toMatchObject({ stuckCount: 2, pendingCount: 2 });
    // Таблица без застрявших строк лишней секцией не попадает — payload не растёт зря.
    expect(tables.notes).toBeUndefined();
  });

  it('без исполнителя снимок остаётся с типизированными секциями — снимок не падает', async () => {
    const snapshot = await buildDiagnosticsSnapshot(makeDb());
    const tables = snapshot.tables as Record<string, any>;
    expect(Object.keys(tables)).toContain('audit_log');
  });

  // Промт КАРМАНА #631: playbook по коду `client.sync.stuck_pending` начинается со
  // слов «найти причину по разбору по таблицам и последней ошибке синка» — а в
  // записи события ни ошибки, ни времени последнего синка не было (пустые поля).
  it('снимок несёт факты о машине: версию, время последнего успешного синка и причину отказа', async () => {
    const sent: Array<Record<string, unknown>> = [];
    await sendDiagnosticsSnapshot(
      makeDb() as never,
      'http://127.0.0.1:3001',
      'PC51-ce34b7d0-7421-4091-b5a6-07ba0a9f5315',
      5,
      'run-1',
      async (_db, _url, _url2, init) => {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true } as Response;
      },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.appVersion).toBe('3.152.0');
    expect(sent[0]?.lastSyncAt).toBe(1_700_000_000_000);
    expect(sent[0]?.lastError).toBe('нужна сеть: сервер не отвечает');
  });

  // Промт КАРМАНА #687 (PC79): сервер узнаёт о пересборке по откату курсора pull'а и
  // узнаёт с опозданием до 10 минут (снимок ходит раз в 10 минут). На этом опоздании
  // очередь PC79 выглядела «застрявшей ДО пересборки» — тревога была ложной. Машина
  // знает время начала точно ⇒ обязана сказать его серверу.
  it('снимок несёт время начала пересборки — сервер узнаёт о пересборке без опоздания', async () => {
    const sent: Array<Record<string, unknown>> = [];
    await sendDiagnosticsSnapshot(
      makeDb() as never,
      'http://127.0.0.1:3001',
      'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35',
      5,
      'run-1',
      async (_db, _url, _url2, init) => {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true } as Response;
      },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.rebuildStartedAt).toBe(facts.rebuildStartedAt);
  });

  // Промт КАРМАНА #1441 (PC79, 07.12.2026): шлюз отдал 504, и клиент написал
  // «diagnostics snapshot not sent». Это неправда — сервер сохраняет снимок первым
  // действием маршрута, и в базе он лежал уже в 00:00:21, а 504 пришёл в 00:00:51.
  // Не дошёл ОТВЕТ, а не снимок: ложь в журнале уводила и разбор, и владельца.
  // Плюс машина названа — иначе запись в корзине промтов остаётся «машина неизвестна».
  it('при 504 клиент пишет «не подтверждён», а не «не отправлен», и называет машину', async () => {
    logMessageMock.mockClear();
    await sendDiagnosticsSnapshot(
      makeDb() as never,
      'http://127.0.0.1:3001',
      'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35',
      5,
      'run-1',
      async () => ({ ok: false, status: 504 }) as Response,
    );

    expect(logMessageMock).toHaveBeenCalledTimes(1);
    const [, , level, message, metadata] = logMessageMock.mock.calls[0] as any[];
    expect(level).toBe('error');
    expect(message).toBe('diagnostics snapshot not acknowledged');
    expect(message).not.toBe('diagnostics snapshot not sent');
    expect(metadata?.status).toBe(504);
    expect(metadata?.clientId).toBe('PC79-3c27dbde-9cec-44cf-8f54-64129e647d35');
    expect(metadata?.critical).toBe(true);
    expect(metadata?.gatewayTimeout).toBe(true);
  });
});
