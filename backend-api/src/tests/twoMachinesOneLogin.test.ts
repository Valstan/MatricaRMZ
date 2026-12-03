import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { deleteAllCriticalEvents, ingestServerLogForCriticalEvent, listCriticalEvents } from '../services/criticalEventsService.js';

/**
 * Один логин на двух машинах — разрешённое состояние (решение владельца,
 * 03.12.2026: «я буду сидеть под своим логином на двух машинах… это не должно
 * быть проблемой, программа должна так уметь»).
 *
 * Что было: вход с другой машины приходил в ленту как «критичная ошибка
 * сервера» (`warn`), и каждое штатное отклонение строки по устареванию (LWW) —
 * тоже. Владелец читал это как поломку, хотя это рабочее поведение:
 * серверная копия новее, клиент берёт её pull'ом.
 *
 * Что стало: оба факта помечены INFO. Факт виден, тревоги нет.
 */
describe('один логин на двух машинах — сведения, а не тревога', () => {
  const originalLogsDir = process.env.MATRICA_LOGS_DIR;
  let logsDir = '';

  beforeEach(async () => {
    logsDir = await mkdtemp(join(tmpdir(), 'matricarmz-two-machines-'));
    process.env.MATRICA_LOGS_DIR = logsDir;
    deleteAllCriticalEvents();
  });

  afterEach(async () => {
    deleteAllCriticalEvents();
    await rm(logsDir, { recursive: true, force: true }).catch(() => {});
    if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
    else process.env.MATRICA_LOGS_DIR = originalLogsDir;
  });

  it('штатный отказ по устареванию (LWW) — INFO, а не «критичная ошибка сервера»', () => {
    // Ровно та строка, что пришла владельцу 03.12.2026, 07:56.
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message:
        'sync conflict rows skipped {"table":"erp_contract_payment_slots","conflicts":15,"client_id":"PC79-3c27dbde","user":"valstan"}',
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.severity).toBe('info');
    expect(events[0]?.eventCode).toBe('server.sync.conflict_resolved');
    expect(events[0]?.title).not.toBe('Критичная ошибка сервера');
    // Факт в сообщении остаётся: сколько строк и в какой таблице отвергнуто.
    expect(events[0]?.humanMessage).toContain('erp_contract_payment_slots');
  });

  it('потеря заполненной карточки не попадает под «штатное» правило', () => {
    // `engine card rows stale skipped` — это НЕ расхождение копий, а потеря
    // содержимого карточки (инцидент 20.10.2026). Правило «штатный LWW → info»
    // такой отказ не должен задевать: события с кодом `server.sync.conflict_resolved`
    // у него быть не должно.
    ingestServerLogForCriticalEvent({
      level: 'warn',
      message: 'engine card rows stale skipped (LWW guard) {"rows":3,"client_id":"PC79-3c27dbde"}',
    });

    const events = listCriticalEvents({ days: 1, limit: 20 });
    expect(events.filter((e) => e.eventCode === 'server.sync.conflict_resolved')).toHaveLength(0);
  });
});

describe('вход с другой машины помечен сведениями (сторож по исходнику)', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../services/clientSettingsService.ts', import.meta.url)),
    'utf8',
  ).replace(/\r\n/g, '\n');

  /** Блок события по его коду. */
  function blockOf(eventCode: string): string {
    const idx = source.indexOf(`eventCode: '${eventCode}'`);
    expect(idx, `событие ${eventCode} не найдено`).toBeGreaterThan(-1);
    const end = source.indexOf('});', idx);
    return source.slice(idx, end === -1 ? idx + 600 : end);
  }

  it('вход на двух машинах — info', () => {
    expect(blockOf('auth.multi_machine_login')).toContain("severity: 'info'");
  });

  it('две копии программы на одной машине остаются warn', () => {
    // Лишняя копия ломает синхронизацию — это по-прежнему надо закрыть.
    expect(blockOf('auth.duplicate_client_install')).toContain("severity: 'warn'");
  });

  it('текст больше не говорит, что черновики становятся общими', () => {
    // Черновики теперь по машинам (`cardDraftIdentity.ts`) — прежняя формулировка
    // стала неправдой и бы выглядела как неисправленная беда.
    expect(blockOf('auth.multi_machine_login')).not.toContain('черновики карточек становятся общими');
    expect(blockOf('auth.multi_machine_login')).toContain('Черновики карточек хранятся по машинам');
  });
});
