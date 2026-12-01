/**
 * Контракт списка таблиц сторожа «строка синхронизации без номера»
 * (промт КАРМАНА #510).
 *
 * Смысл теста — сторож, который молча проверяет не всё. Пропущенная таблица
 * в списке — это дыра, которую сторож не заметит, а лишняя таблица — ложная
 * тревога, после которой сторож перестанут читать. Поэтому список проверяется
 * на полноту и на отсутствие пересечений, а каждое «проверяем / не
 * проверяем» обязано быть с объяснением.
 */
import { SyncTableName } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { PG_SYNC_TABLES } from './pgSyncTables.js';
import { GUARDED_SYNC_TABLES, SKIPPED_SYNC_TABLES, buildUnpublishedRowsQuery } from './syncUnpublishedRowsGuard.js';

/** Таблицы контракта, у которых в PG есть колонка `last_server_seq`. */
function contractTablesWithSeqColumn(): string[] {
  return Object.entries(PG_SYNC_TABLES)
    .filter(([, entry]) => 'lastServerSeq' in entry.drizzle)
    .map(([table]) => table)
    .sort();
}

const guarded = GUARDED_SYNC_TABLES.map((t) => t.table);
const skipped = SKIPPED_SYNC_TABLES.map((t) => t.table);
const contractTables = Object.values(SyncTableName) as string[];

describe('список таблиц сторожа: полнота и отсутствие ложных тревог', () => {
  it('каждая таблица контракта с колонкой last_server_seq — либо проверяется, либо объяснённо пропущена', () => {
    const withColumn = contractTablesWithSeqColumn();
    const covered = new Set([...guarded, ...skipped]);
    const missing = withColumn.filter((t) => !covered.has(t));
    expect(missing, `сторож молча не проверяет: ${missing.join(', ')}`).toEqual([]);
  });

  it('сторож не проверяет то, чего нет в контракте', () => {
    const withColumn = new Set(contractTablesWithSeqColumn());
    const phantoms = guarded.filter((t) => !withColumn.has(t));
    expect(phantoms, `в списке сторожа таблицы без колонки last_server_seq: ${phantoms.join(', ')}`).toEqual([]);
  });

  it('таблица не может быть и проверяемой, и пропущенной', () => {
    const both = guarded.filter((t) => skipped.includes(t));
    expect(both, `и проверяется, и пропущена: ${both.join(', ')}`).toEqual([]);
  });

  it('каждая таблица контракта попадает в один из списков (не потеряна)', () => {
    const covered = new Set([...guarded, ...skipped]);
    const lost = contractTables.filter((t) => !covered.has(t));
    expect(lost, `потеряны: ${lost.join(', ')}`).toEqual([]);
  });

  it('у каждого решения есть объяснение', () => {
    for (const item of GUARDED_SYNC_TABLES) {
      expect(item.why.trim().length, `${item.table}: пустое обоснование`).toBeGreaterThan(10);
      expect(['canonical', 'mirror']).toContain(item.kind);
    }
    for (const item of SKIPPED_SYNC_TABLES) {
      expect(item.why.trim().length, `${item.table}: пустое обоснование`).toBeGreaterThan(10);
    }
  });

  it('имена таблиц безопасны для подстановки в SQL', () => {
    for (const table of [...guarded, ...skipped]) {
      expect(table).toMatch(/^[a-z0-9_]+$/);
    }
  });

  it('таблицы вне контракта синка помечены именно как вне контракта', () => {
    // service_price_history / service_price_orders — серверные таблицы с
    // sync-колонками от шаблона: в контракте их нет, и в проверку они не
    // входят (иначе сторож кричал бы на законное состояние).
    for (const table of ['service_price_history', 'service_price_orders']) {
      expect(contractTables).not.toContain(table);
      expect(skipped).toContain(table);
      const reason = SKIPPED_SYNC_TABLES.find((t) => t.table === table)?.why ?? '';
      expect(reason).toContain('вне контракта');
    }
  });

  it('user_presence и audit_log не проверяются: там NULL законен', () => {
    // user_presence по замыслу не входит в журнал (writeSyncService отсекает
    // его от ledgerInputs), audit_log серверные строки пишет напрямую.
    expect(skipped).toContain('user_presence');
    expect(skipped).toContain('audit_log');
    expect(guarded).not.toContain('user_presence');
    expect(guarded).not.toContain('audit_log');
  });
});

describe('текст запроса сторожа', () => {
  it('только SELECT, с фильтром «номера нет» и «строка опубликована»', () => {
    const sql = buildUnpublishedRowsQuery('attribute_values');
    expect(sql.trim().toLowerCase().startsWith('select')).toBe(true);
    expect(sql).not.toMatch(/\b(insert|update|delete|truncate|drop)\b/i);
    expect(sql).toContain('last_server_seq is null');
    expect(sql).toContain("sync_status = 'synced'");
    expect(sql).toContain('limit');
  });

  it('имя таблицы из белого списка: подстановка параметром невозможна', () => {
    expect(() => buildUnpublishedRowsQuery('attribute_values; drop table users')).toThrow();
    expect(() => buildUnpublishedRowsQuery('Attribute_Values')).toThrow();
  });
});
