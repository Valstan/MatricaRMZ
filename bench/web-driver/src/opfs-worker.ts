// Worker для кандидата «@sqlite.org/sqlite-wasm + OPFS».
//
// Почему Worker: VFS `opfs` держит БД в OPFS через синхронные access-handle'ы,
// а они существуют только в Worker. То есть выбранный драйвер = «Worker + RPC»
// — это не деталь реализации, а форма транспорта, и стенд меряет её как есть.
//
// Протокол: сообщение {id, op, sql?, params?} → ответ {id, ok, value?, error?}.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

// wasm лежит в `bench/public/assets/sqlite3.wasm` и отдается статикой.
// Путь указываем явно: собранный воркер лежит в другом месте, и
// `new URL('sqlite3.wasm', import.meta.url)` внутри пакета на него не указывает.
const WASM_URL = '/assets/sqlite3.wasm';

type Req = { id: number; op: 'open' | 'exec' | 'run' | 'all' | 'get' | 'values' | 'close' | 'size'; sql?: string; params?: unknown[]; path?: string; vfs?: string };

let db: any = null;
let sqlite3: any = null;
const diagnostics: string[] = [];

async function ensure(): Promise<string[]> {
  if (sqlite3) return diagnostics;
  // Перехватываем сообщения движка: предупреждение «Ignoring inability to
  // install 'opfs' sqlite3_vfs» уходит в консоль воркера, а из воркера её не
  // видно — заносим в диагностику отчёта.
  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    diagnostics.push('warn: ' + args.map((a) => String(a)).join(' '));
    origWarn(...args);
  };
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    diagnostics.push('error: ' + args.map((a) => String(a)).join(' '));
    origError(...args);
  };

  sqlite3 = await sqlite3InitModule({
    print: () => {},
    printErr: (...args: unknown[]) => {
      diagnostics.push('printErr: ' + args.map((a) => String(a)).join(' '));
    },
    locateFile: () => WASM_URL,
  });

  diagnostics.push('crossOriginIsolated=' + String((globalThis as never as { crossOriginIsolated?: boolean }).crossOriginIsolated));
  diagnostics.push('SharedArrayBuffer=' + String(typeof SharedArrayBuffer !== 'undefined'));
  diagnostics.push('opfsApi=' + String(typeof navigator.storage?.getDirectory === 'function'));
  diagnostics.push('thisThreadHasOPFS=' + String(sqlite3.opfs?.thisThreadHasOPFS?.()));
  diagnostics.push('vfsOpfs=' + String(sqlite3.capi?.sqlite3_vfs_find?.('opfs') ?? 'n/a'));
  diagnostics.push('sqlite=' + String(sqlite3.version?.libVersion));
  return diagnostics;
}

async function handle(req: Req): Promise<unknown> {
  await ensure();
  switch (req.op) {
    case 'open': {
      const vfs = req.vfs || 'opfs';
      const path = req.path || 'bench.sqlite3';
      try {
        // Сигнатура oo1.DB: (имя файла, ФЛАГИ, имя VFS). Флаги 'c' = создать
        // и открыть на запись; VFS — третьим аргументом. Если VFS не передан,
        // БД открывается дефолтным VFS и падает с SQLITE_CANTOPEN.
        db = new sqlite3.oo1.DB(path, 'c', vfs);
        return { vfs, path, sqliteVersion: sqlite3.version.libVersion, diagnostics };
      } catch (err) {
        throw new Error(
          `${String((err as Error)?.message ?? err)} | диагностика: ${diagnostics.join(' ; ')}`,
        );
      }
    }
    case 'exec': {
      db.exec(req.sql as string);
      return null;
    }
    case 'run': {
      // У oo1.DB нет `run()`: готовим запрос, привязываем параметры, шагаем.
      const stmt = db.prepare(req.sql as string);
      try {
        if ((req.params ?? []).length) stmt.bind((req.params ?? []) as any[]);
        while (stmt.step()) {
          /* выкачиваем строки */
        }
      } finally {
        stmt.finalize();
      }
      return { changes: db.changes() };
    }
    case 'all': {
      return db.selectObjects(req.sql as string, (req.params ?? []) as any[]) as never;
    }
    case 'get': {
      const rows = db.selectObjects(req.sql as string, (req.params ?? []) as any[]) as never;
      return (rows as unknown[])[0] ?? null;
    }
    case 'values': {
      return db.selectValues(req.sql as string, (req.params ?? []) as any[]) as never;
    }
    case 'size': {
      // Размер файла БД в OPFS: имя файла = путь минус ведущий слэш.
      const name = (req.path || 'bench.sqlite3').replace(/^\//, '');
      const root = await navigator.storage.getDirectory();
      const handle = await root.getFileHandle(name);
      const file = await handle.getFile();
      return file.size;
    }
    case 'close': {
      if (db) {
        db.close();
        db = null;
      }
      return null;
    }
    default:
      throw new Error('неизвестная операция: ' + req.op);
  }
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const req = e.data;
  try {
    const value = await handle(req);
    (self as any).postMessage({ id: req.id, ok: true, value });
  } catch (err) {
    (self as any).postMessage({ id: req.id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
