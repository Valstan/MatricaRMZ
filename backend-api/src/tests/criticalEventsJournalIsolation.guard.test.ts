import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

/**
 * Сторож: тесты не пишут в БОЕВОЙ журнал критических событий.
 *
 * Промт КАРМАНА #883: владелец открыл журнал на машине разработчика, увидел
 * 247 записей о провалах синхронизации и счёл их боевыми. Значительная часть
 * была шумом тестов: тест гоняет сверку номеров двигателей на моке без
 * `leftJoin`, падение ловится, и `logError` пишет его в
 * `logs/critical-events.ndjson` — ТОТ ЖЕ файл, который разработчик (и владелец)
 * потом читают как боевой журнал.
 *
 * Число 247 было неправдой, и на этом неправдивом числе строился разбор.
 *
 * Правило: журнал пишется, только если путь к логам задан ЯВНО
 * (`MATRICA_LOGS_DIR`) — так работают тесты, которым журнал и есть предмет
 * проверки. Без явного пути (боевой запуск, локальный сервер) поведение прежнее.
 */
describe('боевой журнал критических событий не засоряется тестами', () => {
  it('тест без явного MATRICA_LOGS_DIR не пишет событие в журнал рядом с репо', async () => {
    const originalLogsDir = process.env.MATRICA_LOGS_DIR;
    delete process.env.MATRICA_LOGS_DIR;
    // Сообщение уникально: журнал отбрасывает повторы за окно в минуту, а
    // файл мог остаться от прошлого прогона — и то и другое сломало бы проверку.
    const message = `engine rmz numbers reconcile failed (probe ${randomUUID()})`;
    try {
      const { ingestServerLogForCriticalEvent } = await import('../services/criticalEventsService.js');
      ingestServerLogForCriticalEvent({
        level: 'error',
        message,
        metadata: { error: 'TypeError: leftJoin is not a function' },
      });
      const journal = join(process.cwd(), 'logs', 'critical-events.ndjson');
      const content = await readFile(journal, 'utf8').catch(() => '');
      expect(
        content,
        'тест записал событие в боевой журнал — провалы парка нельзя считать по этому файлу',
      ).not.toContain(message);
    } finally {
      if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
      else process.env.MATRICA_LOGS_DIR = originalLogsDir;
    }
  });

  it('с явным MATRICA_LOGS_DIR журнал пишется (тесты, которым журнал — предмет проверки)', async () => {
    const originalLogsDir = process.env.MATRICA_LOGS_DIR;
    const dir = await mkdtemp(join(tmpdir(), 'matricarmz-journal-guard-'));
    process.env.MATRICA_LOGS_DIR = dir;
    const message = `engine rmz numbers reconcile failed (probe ${randomUUID()})`;
    try {
      const { ingestServerLogForCriticalEvent } = await import('../services/criticalEventsService.js');
      ingestServerLogForCriticalEvent({
        level: 'error',
        message,
        metadata: { error: 'TypeError: leftJoin is not a function' },
      });
      const content = await readFile(join(dir, 'critical-events.ndjson'), 'utf8');
      expect(content).toContain(message);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
      else process.env.MATRICA_LOGS_DIR = originalLogsDir;
    }
  });
});
