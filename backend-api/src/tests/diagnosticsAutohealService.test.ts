import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeQueuedSelectMock } from './utils/dbMockHelpers.js';

let selectQueue: any[][] = [];
const setClientSyncRequestMock = vi.fn();
const reportSourceMock = vi.fn();
const insertValuesMock = vi.fn().mockResolvedValue({});
const ingestServerCriticalEventMock = vi.fn();
const readRebuildStateMock = vi.fn();

vi.mock('../database/db.js', () => ({
  db: {
    select: makeQueuedSelectMock(selectQueue),
    insert: vi.fn(() => ({
      values: (...args: any[]) => insertValuesMock(...args),
    })),
  },
}));

// Признак «машина пересобирает реплику» считается отдельным модулем (свои запросы к
// снимкам) — здесь он подменён, чтобы очередь выгрузок в тестах осталась прежней.
vi.mock('../services/clientRebuildState.js', () => ({
  readRebuildState: (...args: any[]) => readRebuildStateMock(...args),
}));

vi.mock('../services/clientSettingsService.js', () => ({
  setClientSyncRequest: (...args: any[]) => setClientSyncRequestMock(...args),
}));

// Автолечение берёт отчёт по ОДНОЙ машине: флотный разбор всего парка на каждый
// снимок не укладывался в таймаут шлюза (промт КАРМАНА #1441). Мок отдаёт тот же
// набор данных, но выбирает из него клиента по id — форма ответа повторяет
// боевую (`{ server, client }`).
vi.mock('../services/diagnosticsConsistencyService.js', () => ({
  getConsistencyReportForClient: async (clientId: string) => {
    const all = await reportSourceMock(clientId);
    const server = all?.server ?? null;
    const client = (all?.clients ?? []).find((c: any) => c?.clientId === clientId) ?? null;
    return { server, client };
  },
}));

vi.mock('../services/criticalEventsService.js', () => ({
  ingestServerCriticalEvent: (...args: any[]) => ingestServerCriticalEventMock(...args),
}));

vi.mock('../utils/logger.js', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  describeError: (e: unknown) => ({ error: String(e) }),
}));

/**
 * Загрузка модуля — до измеряемой части (промт КАРМАНА #278).
 *
 * Раньше `await import(...)` стоял внутри каждого теста, и на монорепо-прогоне
 * ожидание загрузки съедало бюджет теста: краснел не тот тест, что проверял не то,
 * а тот, кто первым грузил модуль. Загрузка — подготовка, а не предмет проверки.
 */
const { evaluateAutohealForClient } = await import('../services/diagnosticsAutohealService.js');

describe('diagnostics autoheal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectQueue.length = 0;
    process.env.MATRICA_SYNC_AUTOHEAL_ENABLED = '1';
    process.env.MATRICA_SYNC_AUTOHEAL_COOLDOWN_MS = '60000';
    process.env.MATRICA_SYNC_AUTOHEAL_SAME_FINGERPRINT_COOLDOWN_MS = '3600000';
    process.env.MATRICA_SYNC_DRIFT_THRESHOLD = '2';
    process.env.MATRICA_SYNC_AUTOHEAL_RESET_CONSECUTIVE = '4';
    process.env.MATRICA_SYNC_AUTOHEAL_CRITICAL_CONSECUTIVE = '2';
    process.env.MATRICA_SYNC_AUTOHEAL_FORCE_PULL_CONSECUTIVE = '8';
    readRebuildStateMock.mockResolvedValue({
      rebuilding: false,
      fromSeq: null,
      toSeq: null,
      requestedAt: null,
      requestType: null,
    });
  });

  it('skips when server snapshot is unknown', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    reportSourceMock.mockResolvedValue({
      server: { source: 'unknown', serverSeq: null },
      clients: [{ clientId: 'c1', status: 'drift', snapshotAt: now, diffs: [] }],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('server_snapshot_unknown');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  // Промт КАРМАНА #1441: серверного снимка нет — пересчитывать его на каждый снимок
  // машины нельзя (пересчёт читает журнал целиком и роняет шлюз). Решение откладывается
  // до следующего снимка, а машина не «лечится» вслепую.
  it('без серверного снимка лечение откладывается, а не считается вслепую', async () => {
    reportSourceMock.mockResolvedValue({ server: null, clients: [] });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('server_snapshot_missing');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
    const payloads = insertValuesMock.mock.calls
      .map((c) => (c[0]?.payloadJson ? JSON.parse(c[0].payloadJson) : null))
      .filter(Boolean);
    expect(payloads.some((p) => p?.reason === 'server_snapshot_missing')).toBe(true);
  });

  it('does not enqueue on a single critical spike', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    // 1) client_settings row, 2) diagnostics history rows
    const now = Date.now();
    selectQueue.push(
      [],
      [{ payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 1000, level: 'critical' }), createdAt: now - 1000 }],
    );
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 150000 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 1000,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'drift' },
          ],
        },
      ],
    });
    setClientSyncRequestMock.mockResolvedValue({});
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('below_action_threshold');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  it('respects cooldown for existing request', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    selectQueue.push(
      [{ clientId: 'c1', syncRequestAt: now, syncRequestType: null, syncRequestPayload: '{}' }],
      [{ payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 2000, level: 'degraded' }), createdAt: now - 2000 }],
    );
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 20000 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 1000,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'drift' },
          ],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('below_action_threshold');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  it('does not enqueue for isolated weak drift (below action threshold)', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    selectQueue.push([], []);
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 1000 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 990,
          diffs: [{ kind: 'table', name: 'entities', status: 'drift' }],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('below_action_threshold');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  it('keeps degraded streak in observe mode without immediate reset', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    selectQueue.push(
      [],
      [
        { payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 1_000, level: 'degraded' }), createdAt: now - 1_000 },
      ],
    );
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 15000 },
      clients: [
        {
          clientId: 'c1',
          status: 'warning',
          snapshotAt: now,
          lastPulledServerSeq: 6000,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'warning' },
            { kind: 'entityType', name: 'engine', status: 'warning' },
            { kind: 'entityType', name: 'part', status: 'warning' },
            { kind: 'entityType', name: 'contract', status: 'warning' },
            { kind: 'entityType', name: 'employee', status: 'warning' },
          ],
        },
      ],
    });
    setClientSyncRequestMock.mockResolvedValue({});
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('below_action_threshold');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  it('does not enqueue when report status is ok', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 1000 },
      clients: [{ clientId: 'c1', status: 'ok', snapshotAt: now, lastPulledServerSeq: 1000, diffs: [] }],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('status_ok');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  it('does not enqueue for warning-only signal without streak', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    selectQueue.push([], []);
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 5000 },
      clients: [
        {
          clientId: 'c1',
          status: 'warning',
          snapshotAt: now,
          lastPulledServerSeq: 4990,
          diffs: [
            { kind: 'table', name: 'entities', status: 'warning' },
            { kind: 'entityType', name: 'engine', status: 'warning' },
          ],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('below_action_threshold');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();
  });

  // Инцидент 16.11.2026: клиент висел в critical, автолечение скипалось с
  // `daily_budget_exceeded` — и это знал только журнал. Отложенное лечение должно быть
  // видно: явной отметкой в журнале и тревогой владельцу.
  it('помечает лечение отложенным и поднимает тревогу, когда дневной бюджет исчерпан', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    // 1) история автолечения, 2) строка client_settings
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 2_000, level: 'critical' }), createdAt: now - 2_000 },
        {
          payloadJson: JSON.stringify({ kind: 'autoheal', at: now - 3_000, action: 'enqueue', requestType: 'reset_sync_state_and_pull' }),
          createdAt: now - 3_000,
        },
        {
          payloadJson: JSON.stringify({ kind: 'autoheal', at: now - 4_000, action: 'enqueue', requestType: 'reset_sync_state_and_pull' }),
          createdAt: now - 4_000,
        },
      ],
      [],
    );
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 1000 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 1000,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'drift' },
          ],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('daily_budget_exceeded');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();

    const payloads = insertValuesMock.mock.calls
      .map((c) => (c[0]?.payloadJson ? JSON.parse(c[0].payloadJson) : null))
      .filter(Boolean);
    const deferred = payloads.find((p) => p?.kind === 'autoheal' && p?.reason === 'daily_budget_exceeded');
    expect(deferred?.deferred).toBe(true);
    expect(deferred?.level).toBe('critical');

    expect(ingestServerCriticalEventMock).toHaveBeenCalledTimes(1);
    expect(ingestServerCriticalEventMock.mock.calls[0]?.[0]).toMatchObject({
      eventCode: 'server.sync.autoheal_deferred',
      severity: 'error',
      category: 'sync',
      clientId: 'c1',
    });
  });

  it('не повторяет тревогу об отложенном лечении чаще раза в 6 часов', async () => {
    // оценка — см. модуль, загруженный выше (загрузка не должна съедать бюджет теста)
    const now = Date.now();
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 2_000, level: 'critical' }), createdAt: now - 2_000 },
        {
          payloadJson: JSON.stringify({ kind: 'autoheal', at: now - 3_000, action: 'enqueue', requestType: 'reset_sync_state_and_pull' }),
          createdAt: now - 3_000,
        },
        {
          payloadJson: JSON.stringify({ kind: 'autoheal', at: now - 4_000, action: 'enqueue', requestType: 'reset_sync_state_and_pull' }),
          createdAt: now - 4_000,
        },
        // тот же скип час назад — тревога уже была
        {
          payloadJson: JSON.stringify({ kind: 'autoheal', at: now - 60_000, action: 'skip', reason: 'daily_budget_exceeded', deferred: true }),
          createdAt: now - 60_000,
        },
      ],
      [],
    );
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 1000 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 1000,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'drift' },
          ],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect((r as any).reason).toBe('daily_budget_exceeded');
    expect(ingestServerCriticalEventMock).not.toHaveBeenCalled();
  });

  // Инцидент 02.12.2026, машины PC76 и PC34 (промт КАРМАНА #635): пересборка реплики
  // роняет курсор pull'а, отставание от головы журнала выглядит как дрейф `critical`,
  // и автолечение заказывало машине ещё одну пересборку — поверх идущей. Восстановленные
  // строки получали старый `updated_at`, счётчик «застряло» срабатывал, и владелец
  // получал тревогу «очередь застряла» про очередь, которая обнулялась сама.
  it('машину, которая уже пересобирает реплику, лечить нельзя — лечение поверх пересборки = вторая пересборка', async () => {
    const now = Date.now();
    // Три подряд критичных сигнала — без правила «пересборка» автолечение заказало бы
    // машине пересборку (как и случилось 01.12 в 16:54 и 02.12 в 08:18).
    selectQueue.push(
      [],
      [
        { payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 2_000, level: 'critical' }), createdAt: now - 2_000 },
        { payloadJson: JSON.stringify({ kind: 'autoheal_signal', at: now - 3_000, level: 'critical' }), createdAt: now - 3_000 },
      ],
    );
    readRebuildStateMock.mockResolvedValue({
      rebuilding: true,
      fromSeq: 6_476_315,
      toSeq: 1_223_643,
      requestedAt: now - 600_000,
      requestType: 'reset_sync_state_and_pull',
    });
    reportSourceMock.mockResolvedValue({
      server: { source: 'ledger', serverSeq: 6_495_041 },
      clients: [
        {
          clientId: 'c1',
          status: 'drift',
          snapshotAt: now,
          lastPulledServerSeq: 1_223_643,
          diffs: [
            { kind: 'table', name: 'entities', status: 'drift' },
            { kind: 'table', name: 'attribute_values', status: 'drift' },
          ],
        },
      ],
    });
    const r = await evaluateAutohealForClient('c1');
    expect(r.queued).toBe(false);
    expect((r as any).reason).toBe('client_rebuilding');
    expect(setClientSyncRequestMock).not.toHaveBeenCalled();

    // Причина пропуска названа в ленте автолечения — по ней видно, что машина занята.
    const payloads = insertValuesMock.mock.calls
      .map((c) => (c[0]?.payloadJson ? JSON.parse(c[0].payloadJson) : null))
      .filter(Boolean);
    const skip = payloads.find((p) => p?.kind === 'autoheal' && p?.reason === 'client_rebuilding');
    expect(skip?.rebuilding).toBe(true);
    expect(skip?.cursorFrom).toBe(6_476_315);
    expect(skip?.cursorTo).toBe(1_223_643);
  });
});

