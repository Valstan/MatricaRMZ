// Асинхронный шов над платформенной реализацией SQLite.
//
// Дом этого интерфейса — общий пакет `@matricarmz/client-core`: реализаций
// больше двух (планшет — Capacitor, десктоп/тесты — better-sqlite3, браузер —
// sqlite-wasm + OPFS), а правило «у каждого правила один дом» требует одного
// объявления интерфейса на всех платформах (ADR веб-паритета,
// docs/council/2026-12-03-web-admin-stage2-replica/99-verdict.md, п. 2).
//
// Весь портированный код (миграторы, syncService, сервисы) ходит ТОЛЬКО через
// этот интерфейс — синхронного better-sqlite3-API в переносимом слое быть не
// должно.

export type SqlValue = number | bigint | string | Uint8Array | null;

export type RunResult = {
  changes: number;
};

export interface AsyncSqlite {
  /** Пакет DDL/DML без параметров; допускает несколько statement'ов через `;`. */
  exec(sql: string): Promise<void>;
  /** Один statement с параметрами, без чтения результата. */
  run(sql: string, params?: SqlValue[]): Promise<RunResult>;
  /** Строки объектами по именам колонок. */
  all<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Первая строка объектом или undefined. */
  get<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T | undefined>;
  /** Строки массивами в порядке колонок — формат, который ждёт drizzle sqlite-proxy. */
  values(sql: string, params?: SqlValue[]): Promise<SqlValue[][]>;
  close(): Promise<void>;
}
