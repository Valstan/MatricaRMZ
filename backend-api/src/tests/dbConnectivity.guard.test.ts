import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож правил обрыва связи с PostgreSQL (промт КАРМАНА #915).
 *
 * Что тут стережётся:
 *  1. оба пула PostgreSQL слушают 'error' — без слушателя смерть idle-клиента
 *     роняет весь бэкенд (`emit('error')` без слушателя в Node бросает
 *     исключение);
 *  2. фоновые писатели не теряют причину ошибки: `String(e)` съедает
 *     `.cause`, а из-за этого обрыв связи не отличить от ошибки запроса —
 *     и разбор аварии остаётся без причины;
 *  3. сторож обрыва поднимает одно событие на окно, а не событие на каждый
 *     отказ каждой задачи.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DB_POOL = src('../database/db.ts');
const RO_POOL = src('../services/aiAgentChatLearningService.ts');
const INDEX = src('../index.ts');
const LOGGER = src('../utils/logger.ts');

/**
 * Фоновые писатели, чей отказ означает «задача не выполнена». Их отказ при
 * обрыве связи обязан уходить в счётчик сторожа, а не заводить своё событие.
 *
 * `productionProgramSyncPublisherService.ts` намеренно не в списке: файл в
 * работе другой полосы (общий `backend-api/src/services/sync/`), и трогать
 * его отсюда нельзя — пункт выписан в PENDING.
 */
const BACKGROUND_WRITERS = [
  '../services/sync/usersSyncPublisherService.ts',
  '../services/sync/childrenSyncPublisherService.ts',
  '../services/sync/dictionarySyncPublisherService.ts',
  '../services/sync/engineReclamationSyncPublisherService.ts',
  '../services/sync/ppeSyncPublisherService.ts',
  '../services/sync/signatureDefaultsSyncPublisherService.ts',
  '../services/sync/warehouseLocationsSyncPublisherService.ts',
  '../services/ppeEmployeeMirror.ts',
  '../services/syncPipelineSupervisorService.ts',
  '../services/ai/aiChatAnswerService.ts',
  '../services/ai/aiChatHotlineBridgeService.ts',
  '../services/ai/aiUsageDigestService.ts',
  '../services/ai/logAnalysisAgentService.ts',
  '../services/aiAgentChatLearningService.ts',
  '../services/aiAgentReportsService.ts',
  '../services/engineNumbersService.ts',
  '../services/diagnosticsConsistencyService.ts',
];

describe('пулы PostgreSQL переживают смерть idle-клиента', () => {
  it('основной пул слушает событие error', () => {
    expect(DB_POOL).toContain("pool.on('error'");
  });

  it('пул только-для-чтения тоже слушает событие error', () => {
    expect(RO_POOL).toContain("roPool.on('error'");
  });
});

describe('фоновые писатели не теряют причину ошибки', () => {
  /**
   * Записи в метаданных вызова логгера, где ошибка схлопнута в строку.
   *
   * Проверка идёт по телу вызова `logError`/`logWarn`: `String(e)` в других
   * местах (данные запроса, ответ клиенту) — не потеря причины.
   */
  function lostCauses(text: string): string[] {
    const offenders: string[] = [];
    const re = /log(?:Error|Warn)\([\s\S]{0,300}?error:\s*String\((?:e|err|error)\)/g;
    for (const match of text.matchAll(re)) offenders.push(match[0].replace(/\s+/g, ' ').slice(0, 160));
    return offenders;
  }

  it('в фоновых писателях нет ни одной записи `{ error: String(e) }` в лог', () => {
    const offenders = BACKGROUND_WRITERS.flatMap((rel) => lostCauses(src(rel)).map((line) => `${rel}: ${line}`));
    expect(offenders).toEqual([]);
  });

  it('логгер узнаёт обрыв связи по причине и не заводит своё событие', () => {
    expect(LOGGER).toContain('isDbConnectivityFailure');
    expect(LOGGER).toContain('noteDbConnectivityFailure');
  });
});

describe('сторож обрыва запускается на сервере', () => {
  it('сервер поднимает сторож при старте', () => {
    expect(INDEX).toContain("import { startDbConnectivityGuard } from './services/dbConnectivityGuard.js';");
    expect(INDEX).toContain('startDbConnectivityGuard();');
  });
});
