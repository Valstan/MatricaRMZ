// Движок SQLite в браузере: `@sqlite.org/sqlite-wasm` (выбор по замеру —
// docs/plans/web-admin-parity-2026-12.md §Этап 2, п. 2; стенд bench/web-driver/).
//
// Почему этот файл — общий: ОДИН и тот же движок работает в двух местах:
//   * в Worker браузера с VFS `opfs` — настоящий файл реплики в OPFS;
//   * в node с VFS `memdb` — тем же движком гоняется гейт паритета мигратора
//     (`android-app/src/db/migrations/drizzleChain.test.ts`).
// Значит, логика доступа к SQLite пишется один раз, а не по копии на среду.
//
// ПРАВИЛА API sqlite-wasm 3.54.1, проверенные пробой (не догадки):
//   * `new sqlite3.oo1.DB(path, 'c', vfs)` — путь, флаги, имя VFS;
//   * строки берём `stmt.get({})` (объект с именами колонок) либо `stmt.get([])`
//     (массив значений). Метода `getAsObject()` в этой версии НЕТ;
//   * `stmt.bind(params)` вызываем ТОЛЬКО когда параметры есть: пустой bind для
//     запроса без параметров падает с «This statement has no bindable
//     parameters»;
//   * `db.selectValues(sql, params)` — ловушка: без params отдаёт плоский
//     массив значений первого столбца, а с `[]` падает. Поэтому строки читаем
//     через `prepare/step/get`, а не через `select*`;
//   * VFS в node-сборке: `memdb` (в памяти) и `unix` (файл); `opfs` — только
//     в браузерной сборке и только в Worker.
//
// Типы движка — родные, из пакета (`@sqlite.org/sqlite-wasm`): объявлять свои
// значило бы завести второй дом для API SQLite.

import type {
  Database as SqliteWasmHandle,
  Sqlite3Static,
  SqlValue as WasmSqlValue,
} from '@sqlite.org/sqlite-wasm';

/** Открытая БД поверх движка — тонкий слой над oo1, без транспорта. */
export type SqliteWasmDatabase = {
  /** Выполнить SQL (несколько операторов) без возврата строк. */
  exec(sql: string): void;
  /** Выполнить оператор с параметрами; отдаёт число изменённых строк. */
  run(sql: string, params?: WasmSqlValue[]): number;
  /** Все строки объектами (имя колонки → значение). */
  all<T = Record<string, WasmSqlValue>>(sql: string, params?: WasmSqlValue[]): T[];
  /** Первая строка объектом или null. */
  get<T = Record<string, WasmSqlValue>>(sql: string, params?: WasmSqlValue[]): T | null;
  /** Все строки массивами значений в порядке колонок. */
  values(sql: string, params?: WasmSqlValue[]): WasmSqlValue[][];
  /** Закрыть БД. */
  close(): void;
  /** Версия библиотеки SQLite (для диагностики). */
  sqliteVersion(): string;
};

export type SqliteWasmOpenOptions = {
  /** Имя файла БД (для VFS `opfs` — путь внутри OPFS). */
  path: string;
  /** Имя VFS: `opfs` (браузер, только в Worker) или `memdb` (node и тесты). */
  vfs: string;
  /**
   * Режим журнала. Для `opfs` — обязательно `MEMORY`: по умолчанию SQLite
   * пишет откатный журнал ОТДЕЛЬНЫМ файлом, а это в OPFS удваивает IO на
   * каждую транзакцию — замер показал разницу в 31 раз на наполнении
   * (docs/plans/web-admin-parity-2026-12.md §Этап 2, п. 2).
   */
  journalMode?: string;
};

/** Открыть БД движка. Транспорт (Worker/OPFS или прямой вызов) — снаружи. */
export function openSqliteWasmDatabase(
  module: Sqlite3Static,
  options: SqliteWasmOpenOptions,
): SqliteWasmDatabase {
  const db: SqliteWasmHandle = new module.oo1.DB(options.path, 'c', options.vfs);
  if (options.journalMode) {
    // PRAGMA журнала обязателен ДО первой транзакции — иначе файл-журнал в
    // OPFS уже создан и наполнение идёт в разы медленнее.
    db.exec(`PRAGMA journal_mode=${options.journalMode}`);
  }

  /** Прогнать запрос и собрать строки нужного вида. */
  const collect = <T>(sql: string, params: WasmSqlValue[], asObject: boolean): T[] => {
    const stmt = db.prepare(sql);
    try {
      if (params.length) stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push((asObject ? stmt.get({}) : stmt.get([])) as T);
      }
      return rows;
    } finally {
      stmt.finalize();
    }
  };

  return {
    exec(sql: string): void {
      db.exec(sql);
    },
    run(sql: string, params: WasmSqlValue[] = []): number {
      const stmt = db.prepare(sql);
      try {
        if (params.length) stmt.bind(params);
        while (stmt.step()) {
          /* строки выкачиваются — они не нужны, но шаг исполняет оператор */
        }
      } finally {
        stmt.finalize();
      }
      return db.changes();
    },
    all<T = Record<string, WasmSqlValue>>(sql: string, params: WasmSqlValue[] = []): T[] {
      return collect<T>(sql, params, true);
    },
    get<T = Record<string, WasmSqlValue>>(
      sql: string,
      params: WasmSqlValue[] = [],
    ): T | null {
      const rows = collect<T>(sql, params, true);
      return rows.length ? (rows[0] as T) : null;
    },
    values(sql: string, params: WasmSqlValue[] = []): WasmSqlValue[][] {
      return collect<WasmSqlValue[]>(sql, params, false);
    },
    close(): void {
      db.close();
    },
    sqliteVersion(): string {
      return module.version?.libVersion ?? 'неизвестно';
    },
  };
}
