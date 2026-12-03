// Worker браузерной реплики: движок SQLite в OPFS.
//
// Почему Worker: VFS `opfs` держит БД в OPFS через синхронные access-handle'ы,
// а они существуют ТОЛЬКО в Worker. То есть выбранный драйвер = «Worker + RPC»
// — это форма транспорта, а не деталь реализации.
//
// Протокол: сообщение {id, op, …} → ответ {id, ok, value?} либо {id, ok:false, error}.
// Тот же протокол, что у стенда замера (bench/web-driver/src/opfs-worker.ts), но
// поверх общего движка `client-core/src/sqlite/sqliteWasmEngine.ts` — копии
// движка быть не должно.
import initSqliteWasm from '@sqlite.org/sqlite-wasm';

import { workerScope } from '../platform/web/browserTypes.js';
import { openSqliteWasmDatabase, type SqliteWasmDatabase } from './sqliteWasmEngine.js';

/**
 * Инициализация движка с параметрами (путь к wasm, глушилка вывода).
 *
 * ⚠️ Типы пакета **намеренно** убрали список параметров `init` (примечание в
 * `dist/index.d.mts`: «Please do not reintroduce the removed details»), хотя
 * рантайм их принимает — это документированный способ задать `locateFile`.
 * Поэтому объявляем ровно этот вызов и кастуем один раз, здесь.
 */
type SqliteWasmInit = (options?: {
  print?: (...args: unknown[]) => void;
  printErr?: (...args: unknown[]) => void;
  locateFile?: (path: string) => string;
}) => Promise<import('@sqlite.org/sqlite-wasm').Sqlite3Static>;

const initEngine = initSqliteWasm as unknown as SqliteWasmInit;

type WorkerRequest = {
  id: number;
  op: 'init' | 'exec' | 'run' | 'all' | 'get' | 'values' | 'close';
  sql?: string;
  params?: unknown[];
  path?: string;
  vfs?: string;
  journalMode?: string;
  wasmUrl?: string;
};

type WorkerResponse = { id: number; ok: true; value?: unknown } | { id: number; ok: false; error: string };

let db: SqliteWasmDatabase | null = null;

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.op) {
    case 'init': {
      if (db) {
        db.close();
        db = null;
      }
      const module = await initEngine({
        print: () => {},
        printErr: () => {},
        locateFile: () => req.wasmUrl ?? '',
      });
      db = openSqliteWasmDatabase(module, {
        path: req.path ?? '/client-core.sqlite3',
        vfs: req.vfs ?? 'opfs',
        journalMode: req.journalMode ?? 'MEMORY',
      });
      return { sqliteVersion: db.sqliteVersion(), path: req.path ?? '/client-core.sqlite3' };
    }
    case 'exec': {
      requireDb().exec(req.sql ?? '');
      return null;
    }
    case 'run': {
      return { changes: requireDb().run(req.sql ?? '', (req.params ?? []) as never[]) };
    }
    case 'all': {
      return requireDb().all(req.sql ?? '', (req.params ?? []) as never[]);
    }
    case 'get': {
      return requireDb().get(req.sql ?? '', (req.params ?? []) as never[]);
    }
    case 'values': {
      return requireDb().values(req.sql ?? '', (req.params ?? []) as never[]);
    }
    case 'close': {
      if (db) {
        db.close();
        db = null;
      }
      return null;
    }
    default:
      throw new Error('неизвестная операция реплики: ' + String((req as WorkerRequest).op));
  }
}

/** БД должна быть открыта — иначе это ошибка вызова, а не пустой результат. */
function requireDb(): SqliteWasmDatabase {
  if (!db) throw new Error('реплика не открыта: сначала операция init');
  return db;
}

const scope = workerScope();
scope.onmessage = (event) => {
  const req = event.data as WorkerRequest;
  void handle(req)
    .then((value) => {
      const ok: WorkerResponse = { id: req.id, ok: true, value };
      scope.postMessage(ok);
    })
    .catch((err: unknown) => {
      const failed: WorkerResponse = {
        id: req.id,
        ok: false,
        error: String((err as Error)?.message ?? err),
      };
      scope.postMessage(failed);
    });
};
