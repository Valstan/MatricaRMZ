import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  deleteAllCriticalEvents,
  ingestClientLogForCriticalEvent,
  ingestServerLogForCriticalEvent,
  isIncidentEvent,
  listCriticalEvents,
} from '../services/criticalEventsService.js';
import { LLM_FAILOVER_NOTICE_MESSAGE } from '../services/llmFailoverNotice.js';

describe('criticalEventsService alert hygiene', () => {
  const originalLogsDir = process.env.MATRICA_LOGS_DIR;
  let logsDir = '';

  beforeEach(async () => {
    logsDir = await mkdtemp(join(tmpdir(), 'matricarmz-critical-events-'));
    process.env.MATRICA_LOGS_DIR = logsDir;
    deleteAllCriticalEvents();
  });

  afterEach(async () => {
    deleteAllCriticalEvents();
    await rm(logsDir, { recursive: true, force: true }).catch(() => {});
    if (originalLogsDir == null) {
      delete process.env.MATRICA_LOGS_DIR;
    } else {
      process.env.MATRICA_LOGS_DIR = originalLogsDir;
    }
  });

  it('does not promote plain offline sync failures from client', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'sync failed: Error: offline\nError: offline\n    at fetchWithRetry (...)',
      metadata: { critical: true, clientId: 'pc-1', reason: 'offline' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(0);
  });

  it('keeps non-offline sync failures as client sync incidents', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'sync failed: Error: pull HTTP 502',
      metadata: { critical: true, clientId: 'pc-1' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.pull_gateway_error');
    expect(events[0]?.severity).toBe('error');
  });

  // Текст — ровно тот, что приходит с парка (11.09.2026).
  const dropMessage = (code: string) =>
    `sync failed: Error: net::${code}\nError: net::${code}\n    at SimpleURLLoaderWrapper.<anonymous> (node:electron/js2c/browser_init:2:132481)`;

  function dropAt(timestamp: number, clientId = 'pc-1', code = 'ERR_CONNECTION_TIMED_OUT') {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: dropMessage(code),
      metadata: { component: 'sync', action: 'run', critical: true, clientId },
      timestamp,
    });
  }

  it('records a dropped connection as a quiet network warning, not a sync error', () => {
    dropAt(Date.now());

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.network_transient');
    expect(events[0]?.severity).toBe('warn');
  });

  it('treats every connection-level error seen on the fleet as a drop', () => {
    const t0 = Date.now() - 30 * 60_000;
    ['ERR_TIMED_OUT', 'ERR_NAME_NOT_RESOLVED', 'ERR_HTTP2_PING_FAILED'].forEach((code, i) => dropAt(t0 + i * 60_000, 'pc-1', code));

    const codes = listCriticalEvents({ days: 1, limit: 20 }).map((e) => e.eventCode);
    expect(codes).toEqual(['client.sync.network_transient', 'client.sync.network_transient', 'client.sync.network_transient']);
  });

  it('a tablet names the same drop "Failed to fetch"', () => {
    // Текст с планшета 11.09.2026 (WebView): ответа не было вовсе — это обрыв, а не отказ сервера.
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message:
        'sync failed: TypeError: Failed to fetch\nTypeError: Failed to fetch\n    at ei (https://localhost/assets/bootCapacitor-DQqeamcf.js:802:58943)',
      metadata: { component: 'sync', action: 'run', critical: true, clientId: 'android-1' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.network_transient');
    expect(events[0]?.severity).toBe('warn');
  });

  it('keeps a server refusal a sync error', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'sync failed: Error: state snapshot HTTP 403: {"ok":false,"error":"forbidden"}',
      metadata: { component: 'sync', action: 'run', critical: true, clientId: 'pc-1' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.failed');
    expect(events[0]?.severity).toBe('error');
  });

  it('counts drops sent in one batch separately, and a few an hour stay quiet', () => {
    // Клиент копит логи, пока нет связи, и присылает пачкой: одинаковый текст с разным временем —
    // разные обрывы. Четыре в час — замеренный максимум, который владелец назвал шумом.
    const t0 = Date.now() - 50 * 60_000;
    for (let i = 0; i < 4; i += 1) dropAt(t0 + i * 10 * 60_000);

    const codes = listCriticalEvents({ days: 1, limit: 20 }).map((e) => e.eventCode);
    expect(codes.filter((c) => c === 'client.sync.network_transient')).toHaveLength(4);
    expect(codes).not.toContain('client.sync.network_flapping');
  });

  it('a machine that keeps dropping raises one alert, and only once', () => {
    const t0 = Date.now() - 55 * 60_000;
    for (let i = 0; i < 9; i += 1) dropAt(t0 + i * 5 * 60_000);

    const flapping = listCriticalEvents({ days: 1, limit: 50 }).filter((e) => e.eventCode === 'client.sync.network_flapping');
    expect(flapping).toHaveLength(1);
    expect(flapping[0]?.severity).toBe('error');
    expect(flapping[0]?.category).toBe('network');
    expect(flapping[0]?.clientId).toBe('pc-1');
  });

  it('drops of different machines are not summed', () => {
    const t0 = Date.now() - 20 * 60_000;
    for (let i = 0; i < 5; i += 1) {
      dropAt(t0 + i * 60_000, 'pc-1');
      dropAt(t0 + i * 60_000, 'pc-2');
    }

    const codes = listCriticalEvents({ days: 1, limit: 50 }).map((e) => e.eventCode);
    expect(codes).not.toContain('client.sync.network_flapping');
  });

  it('raises blocked rows reported by the client as their own incident', () => {
    // Клиент сам говорит, что строки не отправятся никогда. До 09.2026 такое
    // было видно только по чужому симптому — счётчику пропусков на сервере.
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'sync blocked rows: 8 row(s) cannot be sent, dependency missing here too',
      metadata: { component: 'sync', action: 'blocked_rows', critical: true, added: 8, total: 8 },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.blocked_rows');
    expect(events[0]?.severity).toBe('error');
  });

  it('does not confuse a blocked-by-auth sync with blocked rows', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'warn',
      message: 'sync blocked: auth required',
      metadata: { component: 'sync', action: 'run', critical: true },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events.map((e) => e.eventCode)).not.toContain('client.sync.blocked_rows');
  });

  // Промт КАРМАНА #1441: надпись «снимок не отправлен» была неправдой — сервер
  // сохраняет снимок первым действием маршрута, и при 504 шлюза он в базе уже лежал.
  // Свой код события читается как «сервер не ответил вовремя», и машина названа.
  it('records an unanswered diagnostics snapshot as its own incident, not a generic flag', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'diagnostics snapshot not acknowledged',
      metadata: { component: 'sync', action: 'diagnostics', critical: true, status: 504, clientId: 'pc-79' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.diagnostics.snapshot_not_acknowledged');
    expect(events[0]?.severity).toBe('error');
    expect(events[0]?.clientId).toBe('pc-79');
  });

  it('a client that got no MiniMax account raises its own incident', () => {
    // Локальный MiniMax на машине оператора не получил аккаунт (пул пуст,
    // поставщик отказал или сеть легла). Клиент шлёт строку с флагом `critical`
    // — сервер заводит из неё событие, а в корзину промтов его несёт сборщик.
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'local-minimax pool unavailable: accounts_exhausted',
      metadata: {
        component: 'local-minimax',
        critical: true,
        code: 'client.minimax.pool_unavailable',
        cause: 'accounts_exhausted',
        reason: 'accounts_exhausted',
      },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.minimax.pool_unavailable');
    expect(events[0]?.severity).toBe('error');
    expect(String(events[0]?.aiDetails)).toContain('accounts_exhausted');
  });

  it('a client whose MiniMax account ran out of balance raises its own incident', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'error',
      message: 'local-minimax quota exhausted: quota_exhausted',
      metadata: {
        component: 'local-minimax',
        critical: true,
        code: 'client.minimax.quota_exhausted',
        cause: 'quota_exhausted',
      },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.minimax.quota_exhausted');
    expect(events[0]?.severity).toBe('error');
  });

  it('demotes transient pipeline bot polling failures to warn', () => {
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'sync pipeline bot poll failed',
      metadata: { component: 'sync', error: 'TypeError: fetch failed', streak: 3 },
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.sync.pipeline_poll_transient');
    expect(events[0]?.severity).toBe('warn');
  });

  it('escalates Telegram getUpdates conflict to error so it reaches the owner', () => {
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'sync pipeline bot poll failed',
      metadata: {
        component: 'sync',
        error:
          'telegram HTTP 409: {"ok":false,"error_code":409,"description":"Conflict: terminated by other getUpdates request; make sure that only one bot instance is running"}',
        streak: 1,
      },
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.sync.pipeline_poll_conflict');
    // error + network: нотификатор шлёт такие владельцу (дефолтные категории),
    // warn не доходил бы никогда — в этом и был пункт PENDING.
    expect(events[0]?.severity).toBe('error');
    expect(events[0]?.category).toBe('network');
  });

  it('demotes poll misconfiguration (401) to warn and config code', () => {
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'sync pipeline bot polling failed',
      metadata: {
        component: 'sync',
        error: 'telegram HTTP 401: {"ok":false,"error_code":401,"description":"Unauthorized"}',
        streak: 2,
      },
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.sync.pipeline_poll_misconfigured');
    expect(events[0]?.severity).toBe('warn');
  });

  it('keeps unknown poll errors as warn (not error)', () => {
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'sync pipeline bot poll failed',
      metadata: { component: 'sync', error: 'telegram HTTP 418: teapot', streak: 4 },
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.sync.pipeline_poll_failed');
    expect(events[0]?.severity).toBe('warn');
  });

  it('flags a full-download update (delta regression) as warn', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'warn',
      message: 'update-applied method=full from=2026.620.1715 to=2026.621.900 downloaded=115048576 full=115048576 (100%)',
      metadata: { component: 'updater', event: 'update-applied', method: 'full', clientId: 'pc-1' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.update.full_download');
    expect(events[0]?.severity).toBe('warn');
  });

  it('does not flag a successful delta update', () => {
    ingestClientLogForCriticalEvent({
      username: 'tester',
      level: 'warn',
      message: 'update-applied method=delta from=2026.620.1715 to=2026.621.900 downloaded=8912345 full=115048576 (8%)',
      metadata: { component: 'updater', event: 'update-applied', method: 'delta', clientId: 'pc-1' },
      timestamp: Date.now(),
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(0);
  });

  // Промт КАРМАНА #677: плановый рестарт бэкенда приходил в ленту владельца
  // как «критичная ошибка сервера» (SIGTERM → drain не успел → ошибка в лог).
  it('does not turn a planned server shutdown into an incident', () => {
    ingestServerLogForCriticalEvent({
      level: 'error',
      message: 'graceful shutdown: drain timed out, exiting',
      metadata: { signal: 'SIGTERM' },
    });

    expect(listCriticalEvents({ days: 1, limit: 20 })).toHaveLength(0);
  });

  it('does not turn a planned server shutdown into an incident on warn either', () => {
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'graceful shutdown: drain timed out, exiting',
      metadata: { signal: 'SIGTERM', drainTimeoutMs: 15_000 },
    });

    expect(listCriticalEvents({ days: 1, limit: 20 })).toHaveLength(0);
  });

  it('keeps a real server failure an incident (the guard must not go blind)', () => {
    ingestServerLogForCriticalEvent({
      level: 'error',
      message: 'db query failed: connection terminated unexpectedly',
      metadata: { error: 'connection terminated unexpectedly' },
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.general.error');
    expect(events[0]?.severity).toBe('error');
  });

  /**
   * Промт КАРМАНА #949: запись о плановом останове (строку написала старая сборка) лежит
   * в общем журнале и доезжает до владельца как задача. Классификатор `isIncidentEvent` —
   * второй слой правила: он спрашивает «инцидент ли это» по самой записи.
   */
  it('запись о плановом останове — не инцидент даже в записи из журнала', () => {
    expect(
      isIncidentEvent({
        source: 'server',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'graceful shutdown: drain timed out, exiting',
          metadata: { signal: 'SIGTERM' },
          timestamp: 1796269852292,
        }),
      }),
    ).toBe(false);
  });

  it('настоящая серверная беда в записи из журнала — инцидент', () => {
    expect(
      isIncidentEvent({
        source: 'server',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'db query failed: connection terminated unexpectedly',
          metadata: { error: 'connection terminated unexpectedly' },
          timestamp: 1796269852292,
        }),
      }),
    ).toBe(true);
  });

  it('сводное событие сторожа (без исходной строки лога) — инцидент', () => {
    expect(
      isIncidentEvent({
        source: 'server',
        aiDetails: JSON.stringify({
          source: 'server',
          eventCode: 'server.ai.karman_failover',
          title: 'Пул Кармана пуст',
          humanMessage: 'Отказов воркера MiniMax за окно: 12.',
          timestamp: 1796269852292,
        }),
      }),
    ).toBe(true);
  });

  // Промт КАРМАНА #937: уведомление о переходе ИИ-звена на платного страхователя
  // пришло в ленту как «критичная ошибка сервера» — сервер отвечал ещё старой сборкой,
  // где уведомление писалось через `logError` (а он всегда ставит `critical: true`).
  it('не поднимает инцидент на уведомлении о переходе ИИ-звена на запасное даже на уровне error', () => {
    ingestServerLogForCriticalEvent({
      level: 'error',
      message: LLM_FAILOVER_NOTICE_MESSAGE,
      metadata: { scope: 'log-analysis', error: 'Error: 503 {"error":"no_free_accounts","reason":"pool_empty"}' },
      critical: true,
    });

    expect(listCriticalEvents({ days: 1, limit: 20 })).toHaveLength(0);
  });

  it('узнаёт уведомление по метке — формулировку можно менять', () => {
    ingestServerLogForCriticalEvent({
      level: 'error',
      message: 'llm: воркер MiniMax молчит — иду к платному страхователю',
      metadata: { scope: 'log-analysis', llmFailover: 'minimax-worker' },
      critical: true,
    });

    expect(listCriticalEvents({ days: 1, limit: 20 })).toHaveLength(0);
  });

  it('настоящая беда рядом с уведомлением остаётся инцидентом', () => {
    // Страхователь не ответил ⇒ вопрос оператора остался без ответа — это уже авария.
    ingestServerLogForCriticalEvent({
      level: 'error',
      message: `${LLM_FAILOVER_NOTICE_MESSAGE}; страхователь тоже не ответил`,
      metadata: { scope: 'log-analysis', error: '503' },
      critical: true,
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('server.general.error');
    expect(events[0]?.severity).toBe('error');
  });
});

