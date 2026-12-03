// Браузерная реплика: адаптер `AsyncSqlite` поверх Worker с OPFS.
//
// Транспорт — Worker + RPC (VFS `opfs` доступен только в Worker), работа с
// SQLite — в воркере (client-core/src/sqlite/webSqliteWorker.ts). Главный поток
// не грузит wasm вовсе: тяжёлый модуль живёт только внутри воркера.
//
// Пути к воркеру и к wasm задаёт сборщик веба: клиентское ядро не знает, где
// лежат ассеты (и не тянет за собой vite-специфичный `?url`-импорт).
import type { AsyncSqlite, RunResult, SqlValue } from '../db/asyncSqlite.js';
import { createModuleWorker, type BrowserWorker } from '../platform/web/browserTypes.js';

export type WebSqliteOptions = {
  /** URL модуля воркера (собирается бандлером веба). */
  workerUrl: string;
  /** URL файла sqlite3.wasm (тот же, что у пакета `@sqlite.org/sqlite-wasm`). */
  wasmUrl: string;
  /** Путь файла реплики внутри OPFS. */
  path?: string;
  /** Имя VFS; по умолчанию `opfs` (файл в OPFS, переживает вкладку). */
  vfs?: string;
  /**
   * Режим журнала; по умолчанию MEMORY — замер показал, что в OPFS файл-журнал
   * удваивает IO на каждую транзакцию (наполнение — в 31 раз медленнее).
   */
  journalMode?: string;
};

type WorkerRequest = { id: number; op: string; sql?: string; params?: unknown[]; path?: string; vfs?: string; journalMode?: string; wasmUrl?: string };
type WorkerResponse = { id: number; ok: boolean; value?: unknown; error?: string };

/**
 * Открыть браузерную реплику и вернуть адаптер шва.
 *
 * Отказ называет причину прямо: без Worker (нет `opfs`), без wasm или с
 * недоступным OPFS оператор должен видеть ЧТО именно не работает.
 */
export async function openWebSqliteAdapter(options: WebSqliteOptions): Promise<AsyncSqlite> {
  const worker: BrowserWorker = createModuleWorker(options.workerUrl);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let seq = 0;

  worker.onmessage = (event) => {
    const msg = event.data as WorkerResponse;
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    if (msg.ok) slot.resolve(msg.value);
    else slot.reject(new Error(msg.error ?? 'ошибка реплики'));
  };

  const call = (req: Omit<WorkerRequest, 'id'>): Promise<unknown> => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  };

  await call({
    op: 'init',
    wasmUrl: options.wasmUrl,
    path: options.path ?? '/client-core.sqlite3',
    vfs: options.vfs ?? 'opfs',
    journalMode: options.journalMode ?? 'MEMORY',
  });

  return {
    async exec(sql: string): Promise<void> {
      await call({ op: 'exec', sql });
    },
    async run(sql: string, params: SqlValue[] = []): Promise<RunResult> {
      const res = (await call({ op: 'run', sql, params })) as { changes?: number };
      return { changes: Number(res?.changes ?? 0) };
    },
    async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
      return (await call({ op: 'all', sql, params })) as T[];
    },
    async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
      const row = (await call({ op: 'get', sql, params })) as T | null;
      return row ?? undefined;
    },
    async values(sql: string, params: SqlValue[] = []): Promise<SqlValue[][]> {
      return (await call({ op: 'values', sql, params })) as SqlValue[][];
    },
    async close(): Promise<void> {
      await call({ op: 'close' });
      worker.terminate();
    },
  };
}
