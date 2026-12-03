// Адаптер `AsyncSqlite` поверх движка sqlite-wasm.
//
// Это ТРЕТЬЯ реализация шва (планшет — Capacitor, десктоп/тесты —
// better-sqlite3, браузер — sqlite-wasm + OPFS). Шов один, реализации
// добавляются: правило «у каждого правила один дом» про интерфейс, а не про
// число реализаций (docs/council/2026-12-03-web-admin-stage2-replica/
// 99-verdict.md, п. 2).
import type { AsyncSqlite, RunResult, SqlValue } from '../db/asyncSqlite.js';
import type { SqliteWasmDatabase } from './sqliteWasmEngine.js';

/**
 * Адаптер шва на движок sqlite-wasm.
 *
 * Значения параметров переходят без приведения: набор типов SQLite у пакета
 * (`SqlValue`) шире нашего шва (`bigint`, `Uint8Array` входят в оба), а лишние
 * приведения были бы молчаливой подменой значения.
 */
export function createSqliteWasmAsyncAdapter(db: SqliteWasmDatabase): AsyncSqlite {
  return {
    async exec(sql: string): Promise<void> {
      db.exec(sql);
    },
    async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
      return { changes: db.run(sql, params) };
    },
    async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
      return db.all<T>(sql, params);
    },
    async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
      const row = db.get<T>(sql, params);
      return row ?? undefined;
    },
    async values(sql: string, params: SqlValue[] = []): Promise<SqlValue[][]> {
      return db.values(sql, params) as SqlValue[][];
    },
    async close(): Promise<void> {
      db.close();
    },
  };
}
