import { describe, expect, it } from 'vitest';

import { shouldAlertEvent } from '../services/criticalEventsTelegramService.js';
import { LLM_FAILOVER_NOTICE_MESSAGE } from '../services/llmFailoverNotice.js';
import type { CriticalEventRecord } from '../services/criticalEventsService.js';

/**
 * Промт КАРМАНА #949: событие `server.general.error` «graceful shutdown: drain timed out,
 * exiting» (03.12.2026 06:50:52 МСК, запись `8fb13eae-…`) доехало до владельца как
 * «критичная ошибка сервера».
 *
 * Строку записал УХОДЯЩИЙ инстанс старой сборки (журнал общий для обоих инстансов и
 * переживает перезапуск), а доставили её новые инстансы — и лента тревоги, и корзина
 * промтов. Правка #677 закрыла запись таких строк; доставка оставалась открытой.
 *
 * Здесь проверяется второй слой: каналы тревоги (Telegram и МАКС берут этот отбор оба).
 */
describe('каналы тревоги не поднимают тревогу на плановый останов сервера', () => {
  const opts = { errorEnabled: true, errorCategories: new Set(['sync', 'network', 'database', 'backend']) };

  const shutdownEvent = (overrides: Partial<CriticalEventRecord> = {}): CriticalEventRecord => ({
    id: 'evt-shutdown',
    createdAt: 1796269852292,
    source: 'server',
    severity: 'error',
    category: 'backend',
    eventCode: 'server.general.error',
    title: 'Критичная ошибка сервера',
    humanMessage: 'Критичная ошибка сервера: graceful shutdown: drain timed out, exiting',
    aiDetails: JSON.stringify({
      source: 'server',
      level: 'error',
      message: 'graceful shutdown: drain timed out, exiting',
      metadata: { signal: 'SIGTERM' },
      timestamp: 1796269852292,
    }),
    username: null,
    clientId: null,
    fingerprint: 'server|null||server.general.error|graceful shutdown: drain timed out, exiting',
    ...overrides,
  });

  it('плановый останов тревогой не считается', () => {
    expect(shouldAlertEvent(shutdownEvent(), opts)).toBe(false);
  });

  it('уведомление об отказе ИИ-звена (строка старой сборки, без метки) — тоже не тревога', () => {
    expect(
      shouldAlertEvent(
        shutdownEvent({
          id: 'evt-llm',
          humanMessage: `Критичная ошибка сервера: ${LLM_FAILOVER_NOTICE_MESSAGE}`,
          aiDetails: JSON.stringify({
            source: 'server',
            level: 'error',
            message: LLM_FAILOVER_NOTICE_MESSAGE,
            metadata: { scope: 'log-analysis', error: '503 pool_empty' },
            timestamp: 1796269852292,
          }),
        }),
        opts,
      ),
    ).toBe(false);
  });

  it('настоящая серверная беда тревогой остаётся (сторож не слепнет)', () => {
    expect(
      shouldAlertEvent(
        shutdownEvent({
          id: 'evt-real',
          humanMessage: 'Критичная ошибка сервера: db query failed: connection terminated unexpectedly',
          aiDetails: JSON.stringify({
            source: 'server',
            level: 'error',
            message: 'db query failed: connection terminated unexpectedly',
            metadata: { error: 'connection terminated unexpectedly' },
            timestamp: 1796269852292,
          }),
        }),
        opts,
      ),
    ).toBe(true);
  });

  it('сводное событие сторожа (без исходной строки лога) — тревога по построению', () => {
    expect(
      shouldAlertEvent(
        shutdownEvent({
          id: 'evt-summary',
          eventCode: 'server.ai.karman_failover',
          title: 'Пул Кармана пуст — запросы ИИ уходят на платного страхователя',
          humanMessage: 'Отказов воркера MiniMax за окно: 12. Причины: pool_empty — 12.',
          aiDetails: JSON.stringify({
            source: 'server',
            eventCode: 'server.ai.karman_failover',
            title: 'Пул Кармана пуст',
            humanMessage: 'Отказов воркера MiniMax за окно: 12.',
            timestamp: 1796269852292,
          }),
        }),
        opts,
      ),
    ).toBe(true);
  });

  it('клиентская запись правил сервера не касается', () => {
    expect(
      shouldAlertEvent(
        shutdownEvent({
          id: 'evt-client',
          source: 'client',
          clientId: 'PC20-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
          humanMessage: 'Критичная ошибка сервера: graceful shutdown: drain timed out, exiting',
        }),
        opts,
      ),
    ).toBe(true);
  });
});
