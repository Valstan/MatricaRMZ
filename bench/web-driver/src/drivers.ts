// Адаптеры кандидатов драйвера БД для браузера.
// Все три реализуют ОДИН и тот же интерфейс — `AsyncSqlite` из
// `android-app/src/db/asyncSqlite.ts` (тот самый, что у планшета).
import initSqlJs from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { CapacitorSQLite } from '@capacitor-community/sqlite';

import { idbGet, idbPut } from './idb.js';
import type { AsyncSqlite, Driver, DriverId, DriverOptions, SqlValue } from './types.js';

type Row = Record<string, SqlValue>;

/* ─────────────────────────── кандидат «sql.js» (контроль) ───────────────────────────
   Движок держит БД в памяти; персистентность — ручная выгрузка ВЕСЬГО файла.
   Это ровно тот класс цены, который надо измерить, а не обойти.
   ─────────────────────────────────────────────────────────────────────────────────── */
function wrapSqlJs(db: any): AsyncSqlite {
  return {
    async exec(sql: string) {
      db.exec(sql);
    },
    async run(sql: string, params: SqlValue[] = []) {
      db.run(sql, params as never[]);
      return { changes: db.getRowsModified() };
    },
    async all(sql: string, params: SqlValue[] = []) {
      const stmt = db.prepare(sql);
      try {
        stmt.bind(params as never[]);
        const rows: Row[] = [];
        while (stmt.step()) rows.push(stmt.getAsObject());
        return rows as never;
      } finally {
        stmt.free();
      }
    },
    async get(sql: string, params: SqlValue[] = []) {
      const rows = await this.all(sql, params);
      return rows[0];
    },
    async values(sql: string, params: SqlValue[] = []) {
      const stmt = db.prepare(sql);
      try {
        stmt.bind(params as never[]);
        const rows: SqlValue[][] = [];
        while (stmt.step()) rows.push(stmt.get() as SqlValue[]);
        return rows;
      } finally {
        stmt.free();
      }
    },
    async close() {
      db.close();
    },
  };
}

async function createSqlJsDriver(runId: string): Promise<Driver> {
  const SQL = await initSqlJs({ locateFile: () => sqlWasmUrl });
  const key = `sqljs-${runId}`;
  let db: any = null;
  return {
    id: 'sqljs',
    label: 'sql.js 1.14.1 — движок в памяти, файл выгружается в IndexedDB вручную',
    storageNote: 'persist() = export() всего файла + запись в IndexedDB (O(размер БД))',
    async open() {
      const bytes = await idbGet(key);
      db = bytes ? new SQL.Database(bytes) : new SQL.Database();
      return wrapSqlJs(db);
    },
    async persist() {
      const bytes = db.export();
      await idbPut(key, bytes);
    },
    async size() {
      const bytes = await idbGet(key);
      return bytes ? bytes.length : 0;
    },
  };
}

/* ───────────── кандидат «веб-путь @capacitor-community/sqlite» (jeep-sqlite) ─────────────
   Тот же плагин, что у планшета, но web-реализация: jeep-sqlite + sql.js +
   web-хранилище на localforage (IndexedDB). Ключевые свойства, которые надо измерить:
   `autoSave` по умолчанию false ⇒ сохранение явное, и оно выгружает ВЕСЬ файл БД.

   Особенности API, которые видно только в исходниках jeep-sqlite 2.8.0:
   • `execute` НЕ принимает параметры — только голый SQL; параметры идут через `run`;
   • `query`/`run` возвращают `{ values }` / `{ changes: { changes, lastId } }`;
   • хранилище (localforage) открывает сам элемент `<jeep-sqlite>` в connectedCallback —
     до `initWebStore()` плагин бросает «WebStore is not open yet».
   ────────────────────────────────────────────────────────────────────────────────────────────── */
async function createJeepDriver(runId: string): Promise<Driver> {
  // jeep-sqlite подключён нативным ES-модулем (см. bench/index.html): его
  // пред-бандл нельзя пропускать через бандлер — ломается линковка wasm.
  await customElements.whenDefined('jeep-sqlite');
  const element = document.querySelector('jeep-sqlite') as (HTMLElement & {
    isStoreOpen?: () => Promise<boolean>;
  }) | null;
  if (!element) throw new Error('jeep-sqlite: элемент <jeep-sqlite> не найден в DOM');
  for (let i = 0; i < 200; i++) {
    if (await element.isStoreOpen?.()) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  await CapacitorSQLite.initWebStore();

  const database = `bench-${runId}`;
  let opened = false;

  const ensureOpen = async () => {
    if (opened) return;
    await CapacitorSQLite.createConnection({
      database,
      encrypted: false,
      mode: 'no-encryption',
      version: 1,
      readonly: false,
    });
    await CapacitorSQLite.open({ database });
    opened = true;
  };

  return {
    id: 'jeep',
    label: '@capacitor-community/sqlite 8.1.0 (web-реализация) → jeep-sqlite 2.8.0 + sql.js + localforage (IndexedDB)',
    storageNote: 'saveToStore() = export() всего файла БД в web-хранилище (localforage/IndexedDB); autoSave по умолчанию false',
    async open() {
      await ensureOpen();
      const wrap = (): AsyncSqlite => ({
        async exec(sql: string) {
          await CapacitorSQLite.execute({ database, statements: sql, transaction: false });
        },
        async run(sql: string, params: SqlValue[] = []) {
          const res = (await CapacitorSQLite.run({
            database,
            statement: sql,
            values: params as never[],
            transaction: false,
          })) as { changes?: { changes?: number } };
          return { changes: Number(res?.changes?.changes ?? 0) };
        },
        async all(sql: string, params: SqlValue[] = []) {
          const res = (await CapacitorSQLite.query({
            database,
            statement: sql,
            values: params as never[],
          })) as { values?: Row[] };
          return ((res?.values ?? []) as never);
        },
        async get(sql: string, params: SqlValue[] = []) {
          const rows = await this.all(sql, params);
          return rows[0];
        },
        async values(sql: string, params: SqlValue[] = []) {
          // jeep-sqlite отдаёт строки объектами; `rowsAsArray` веб-реализация
          // игнорирует — приводим сами.
          const rows = await this.all(sql, params);
          return (rows as Row[]).map((row) => Object.values(row)) as SqlValue[][];
        },
        async close() {
          await CapacitorSQLite.close({ database });
          opened = false;
        },
      });
      return wrap();
    },
    async persist() {
      await CapacitorSQLite.saveToStore({ database });
    },
    async size() {
      // Размер файла в web-хранилище jeep отдельно не отдаётся — меряем
      // выгрузкой (это и есть цена сохранения).
      return 0;
    },
  };
}

/* ───────────── кандидат «@sqlite.org/sqlite-wasm + OPFS» (настоящий файл) ─────────────
   VFS `opfs` доступен только в Worker ⇒ драйвер = Worker + RPC. Пишет сразу в
   файл, без выгрузки целиком.
   ─────────────────────────────────────────────────────────────────────────────────────────── */
type WorkerReq = { id: number; op: string; sql?: string; params?: unknown[]; path?: string; vfs?: string };

async function createWasmDriver(runId: string, options: DriverOptions): Promise<Driver> {
  const worker = new Worker(new URL('./opfs-worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let seq = 0;

  worker.onmessage = (e: MessageEvent) => {
    const msg = e.data as { id: number; ok: boolean; value?: unknown; error?: string };
    const slot = pending.get(msg.id);
    if (!slot) return;
    pending.delete(msg.id);
    if (msg.ok) slot.resolve(msg.value);
    else slot.reject(new Error(msg.error ?? 'ошибка worker'));
  };

  const call = (req: Omit<WorkerReq, 'id'>): Promise<unknown> => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id } as WorkerReq);
    });
  };

  const path = `/bench-${runId}.sqlite3`;
  let opened = false;

  return {
    id: 'wasm-opfs',
    label: '@sqlite.org/sqlite-wasm 3.54.1 + VFS opfs (настоящий файл в OPFS, доступ только из Worker)',
    storageNote: 'записи идут сразу в файл OPFS постранично; выгрузки целиком нет',
    async open() {
      if (!opened) {
        await call({ op: 'open', path, vfs: 'opfs' });
        opened = true;
        // Режим журнала: по умолчанию SQLite пишет откатный журнал отдельным
        // файлом, и в OPFS это удваивает IO на каждую транзакцию. `memory`
        // убирает файл-журнал (плата — нет отката транзакции, но откат в вебе
        // и так «rebuild реплики + полный pull»).
        if (options.journal === 'memory') {
          await call({ op: 'exec', sql: 'PRAGMA journal_mode=MEMORY' });
        }
      }
      const wrap = (): AsyncSqlite => ({
        async exec(sql: string) {
          await call({ op: 'exec', sql });
        },        async run(sql: string, params: SqlValue[] = []) {
          const res = (await call({ op: 'run', sql, params })) as { changes?: number };
          return { changes: Number(res?.changes ?? 0) };
        },
        async all(sql: string, params: SqlValue[] = []) {
          return (await call({ op: 'all', sql, params })) as never;
        },
        async get(sql: string, params: SqlValue[] = []) {
          return (await call({ op: 'get', sql, params })) as never;
        },
        async values(sql: string, params: SqlValue[] = []) {
          return (await call({ op: 'values', sql, params })) as never;
        },
        async close() {
          await call({ op: 'close' });
          opened = false;
        },
      });
      return wrap();
    },
    async persist() {
      // Пишет сразу в файл — отдельного шага сохранения нет.
    },
    async size() {
      try {
        return Number((await call({ op: 'size', path })) ?? 0);
      } catch {
        return 0;
      }
    },
  };
}

export async function createDriver(id: DriverId, runId: string, options: DriverOptions = {}): Promise<Driver> {
  if (id === 'sqljs') return createSqlJsDriver(runId);
  if (id === 'jeep') return createJeepDriver(runId);
  if (id === 'wasm-opfs') return createWasmDriver(runId, options);
  throw new Error('неизвестный кандидат: ' + id);
}
