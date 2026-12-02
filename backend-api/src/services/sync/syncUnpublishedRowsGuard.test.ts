/**
 * Сторож «строка синхронизации без номера в журнале» (промт КАРМАНА #510).
 *
 * Тест ловит ровно ту дыру, ради которой сторож и ставился: строка лежит в
 * базе, номер в журнале синхронизации ей не выдан ⇒ pull её парку не
 * привезёт никогда. До починки это стоило месяцы тихих потерь (промт КАРМАНА
 * #503, PR 2263).
 *
 * БД в тесте — мок: тест стоит в общем CI, где PostgreSQL нет. Смысл проверки
 * не в SQL, а в цепочке «проход → событие → список критических событий» и в
 * дедупликации. Текст запроса проверяется тут же (только SELECT).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { poolQuery } = vi.hoisted(() => ({ poolQuery: vi.fn() }));

vi.mock('../../database/db.js', () => ({
  db: {
    select: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    execute: vi.fn(async () => ({ rows: [] })),
  },
  pool: { query: poolQuery, end: vi.fn() },
}));

type GuardModule = typeof import('./syncUnpublishedRowsGuard.js');
type EventsModule = typeof import('../criticalEventsService.js');

let logsDir = '';
let guard: GuardModule;
let events: EventsModule;

/** Фикстура БД: таблица → сколько строк без номера насчитал проход. */
function fakeDb(fixture: Record<string, { seen: number; live: number }>) {
  poolQuery.mockImplementation(async (sql: string) => {
    const table = /from public\.([a-z0-9_]+)/.exec(sql)?.[1] ?? '';
    const row = fixture[table];
    return { rows: [{ seen: row?.seen ?? 0, live: row?.live ?? 0 }] };
  });
}

beforeEach(async () => {
  vi.resetModules();
  logsDir = mkdtempSync(join(tmpdir(), 'matrica-sync-guard-'));
  process.env.MATRICA_LOGS_DIR = logsDir;
  poolQuery.mockReset();
  guard = await import('./syncUnpublishedRowsGuard.js');
  events = await import('../criticalEventsService.js');
});

afterEach(() => {
  rmSync(logsDir, { recursive: true, force: true });
  delete process.env.MATRICA_LOGS_DIR;
  delete process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_ENABLED;
  delete process.env.MATRICA_INSTANCE_ROLE;
  guard.stopUnpublishedRowsGuard();
});

function guardEvents() {
  return events.listCriticalEvents({ days: 3, limit: 1000 }).filter((e) => e.eventCode === guard.UNPUBLISHED_ROWS_EVENT_CODE);
}

describe('сторож строк синхронизации без номера', () => {
  it('строка без номера ⇒ событие в «Критических событиях» с таблицей и числом', async () => {
    fakeDb({ attribute_values: { seen: 7, live: 5 } });

    const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(res.raised).toBe(1);
    const found = guardEvents();
    expect(found).toHaveLength(1);
    expect(found[0]?.humanMessage).toContain('attribute_values');
    expect(found[0]?.humanMessage).toContain('7');
    expect(found[0]?.severity).toBe('warn');
    expect(found[0]?.category).toBe('sync');
    expect(found[0]?.source).toBe('server');
  });

  it('строк без номера нет ⇒ события нет', async () => {
    fakeDb({});

    const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(res.raised).toBe(0);
    expect(res.findings).toEqual([]);
    expect(guardEvents()).toHaveLength(0);
  });

  it('повторный проход с тем же числом не плодит дубликаты', async () => {
    fakeDb({ attribute_values: { seen: 7, live: 5 } });

    await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });
    await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });
    const third = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(third.raised).toBe(0);
    expect(guardEvents()).toHaveLength(1);
  });

  it('число изменилось ⇒ новое событие (дыра выросла или починилась)', async () => {
    fakeDb({ attribute_values: { seen: 7, live: 5 } });
    await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    fakeDb({ attribute_values: { seen: 9, live: 6 } });
    const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(res.raised).toBe(1);
    const found = guardEvents();
    expect(found).toHaveLength(2);
    // Порядок НЕ проверяем: список критических событий сортируется по времени
    // создания, а два прохода подряд могут лечь в одну миллисекунду — при равном
    // времени порядок не определён (тест падал на быстрой машине: CI 02.12.2026,
    // PR #2268). Проверяем СОДЕРЖАНИЕ: события два — со старым числом и с новым.
    const texts = found.map((e) => String(e.humanMessage));
    expect(texts.some((t) => t.includes('7'))).toBe(true);
    expect(texts.some((t) => t.includes('9'))).toBe(true);
  });

  // Тот же случай, но С ДЕТЕРМИНИРОВАННЫМ столкновением времени: часы заморожены,
  // оба события получают одно и то же время создания ⇒ порядок списка заведомо
  // не определён. Пока этот тест стоит, флак не вернётся молча.
  it('два события с одинаковым временем: порядок не важен — важно, что оба на месте', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      fakeDb({ attribute_values: { seen: 7, live: 5 } });
      await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

      fakeDb({ attribute_values: { seen: 9, live: 6 } });
      const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

      expect(res.raised).toBe(1);
      const texts = guardEvents().map((e) => String(e.humanMessage));
      expect(texts).toHaveLength(2);
      expect(texts.some((t) => t.includes('7'))).toBe(true);
      expect(texts.some((t) => t.includes('9'))).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('разные таблицы — разные события', async () => {
    fakeDb({ attribute_values: { seen: 3, live: 3 }, entities: { seen: 2, live: 1 } });

    const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(res.raised).toBe(2);
    const texts = guardEvents().map((e) => e.humanMessage);
    expect(texts.some((t) => t.includes('attribute_values') && t.includes('3'))).toBe(true);
    expect(texts.some((t) => t.includes('entities') && t.includes('2'))).toBe(true);
  });

  it('проверка только читает базу (никаких insert/update/delete)', async () => {
    fakeDb({});

    await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 1000 });

    expect(poolQuery).toHaveBeenCalled();
    for (const [sql] of poolQuery.mock.calls as Array<[string]>) {
      expect(String(sql).trim().toLowerCase().startsWith('select')).toBe(true);
      expect(String(sql)).not.toMatch(/\b(insert|update|delete|truncate|drop)\b/i);
      expect(String(sql)).toContain('last_server_seq is null');
      expect(String(sql)).toContain("sync_status = 'synced'");
    }
  });

  it('потолок просмотра помечается: число может быть неполным', async () => {
    fakeDb({ attribute_values: { seen: 50, live: 50 } });

    const res = await guard.runUnpublishedRowsGuardOnce({ ageGuardMs: 0, maxRows: 50 });

    expect(res.findings[0]?.capped).toBe(true);
    expect(guardEvents()[0]?.humanMessage).toContain('не менее 50');
  });
});

describe('фоновый режим сторожа', () => {
  it('на не-primary инстансе сторож не поднимается', async () => {
    process.env.MATRICA_INSTANCE_ROLE = 'secondary';
    fakeDb({});

    guard.startUnpublishedRowsGuard();
    await new Promise((r) => setTimeout(r, 20));

    expect(poolQuery).not.toHaveBeenCalled();
  });

  it('выключатель MATRICA_SYNC_UNPUBLISHED_GUARD_ENABLED=false снимает сторож', async () => {
    process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_ENABLED = 'false';
    fakeDb({});

    guard.startUnpublishedRowsGuard();
    await new Promise((r) => setTimeout(r, 20));

    expect(poolQuery).not.toHaveBeenCalled();
  });

  it('на primary инстансе сторож поднимается и читает базу', async () => {
    process.env.MATRICA_INSTANCE_ROLE = 'primary';
    fakeDb({});

    guard.startUnpublishedRowsGuard();
    await new Promise((r) => setTimeout(r, 30));

    expect(poolQuery).toHaveBeenCalled();
  });
});
