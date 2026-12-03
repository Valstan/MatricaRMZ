// Движок sqlite-wasm в node — для гейта паритета мигратора.
//
// Зачем: гейт (в) этапа 2 проверяет, что БД, собранная БРАУЗЕРНЫМ движком,
// схемно совпадает с БД десктопного пути. Транспорт браузера (Worker + OPFS)
// в CI не запустить, но ДВИЖОК — тот же самый, и в node-сборке он умеет VFS
// `memdb` (БД в памяти). Значит, гейт гоняет настоящий движок выбранного
// кандидата, а не его имитацию.
//
// Отдельно: VFS `memory` в node-сборке ОТСУТСТВУЕТ (проверено пробой:
// `sqlite3_vfs_find('memory')` → 0), а `memdb` есть. Имя файла в `memdb`
// условное — на диск ничего не пишется.
import initSqliteWasm from '@sqlite.org/sqlite-wasm';

import { openSqliteWasmDatabase, type SqliteWasmDatabase } from './sqliteWasmEngine.js';

export type NodeSqliteWasmOptions = {
  /** Условное имя БД (в `memdb` имя не соответствует файлу на диске). */
  path?: string;
  /** Режим журнала; по умолчанию MEMORY — как в браузерной реплике. */
  journalMode?: string;
};

/** Открыть БД движка sqlite-wasm в node (в памяти, без файла на диске). */
export async function openNodeSqliteWasmDatabase(
  options: NodeSqliteWasmOptions = {},
): Promise<SqliteWasmDatabase> {
  const module = await initSqliteWasm();
  return openSqliteWasmDatabase(module, {
    path: options.path ?? '/client-core-node.sqlite3',
    vfs: 'memdb',
    journalMode: options.journalMode ?? 'MEMORY',
  });
}
