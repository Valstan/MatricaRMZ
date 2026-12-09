// Шим 'node:fs' для БРАУЗЕРА.
//
// У браузера нет диска. Файлы программы (снимки, выгрузки, папка данных) живут
// в хранилище браузера — тем же хранилищем, что и на планшете
// (`client-core/src/shims/fsStore.ts`, localStorage). Ключи совпадают ⇒ один дом
// правила.
//
// ЧТО ЗДЕСЬ. Служебные файлы программы: чтение/запись, переименование, удаление.
// БОЛЬШОЕ (реплика БД, фото вложений) идёт через OPFS-адаптер БД
// (`client-core/src/sqlite/webSqlite.ts`) и файловый домен веба (этап 4.4 плана).
//
// ЧЕСТНОСТЬ. Путь, который нельзя записать, — ложь: `writeFileSync` на «/web/…»
// отвечает «файловой системы нет», а не «создал файл». Операции, которых в
// браузере нет по природе (права доступа, каталоги, потоки), — честный отказ с
// причиной.
//
// ОБРАЗЕЦ: `android-app/src/shims/nodeFs.ts` (планшет) — тот же приём, то же
// хранилище. Список функций — по фактическому набору импортов main-сервисов.

import { fsKey, fsRead, fsRemove, fsStat, fsWrite } from '../../shims/fsStore.js';

/** Причина отказа: в браузере файловой системы нет. */
function noFs(what: string): string {
  return `в браузере нет файловой системы: ${what}`;
}

/** Существует ли файл (служебный файл программы в хранилище браузера). */
export function existsSync(path: string): boolean {
  return fsStat(fsKey(path)) != null;
}

export function readFileSync(path: string, _encoding?: string): string {
  const value = fsRead(fsKey(path));
  if (value == null) {
    throw new Error(noFs(`файл «${path}» недоступен (служебные файлы программы лежат в хранилище браузера)`));
  }
  return value;
}

export function writeFileSync(path: string, data: string | Uint8Array): void {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  fsWrite(fsKey(path), text);
}

export function appendFileSync(path: string, data: string | Uint8Array): void {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  const prev = fsRead(fsKey(path)) ?? '';
  fsWrite(fsKey(path), prev + text);
}

/** Каталогов в браузере нет: иерархия виртуальная (префикс пути и есть «каталог»). */
export function mkdirSync(_path: string, _options?: unknown): void {
  /* создавать нечего */
}

export function rmSync(path: string, _options?: unknown): void {
  fsRemove(fsKey(path));
}

export function renameSync(from: string, to: string): void {
  const value = fsRead(fsKey(from));
  if (value == null) {
    throw new Error(noFs(`файл «${from}» не найден`));
  }
  fsWrite(fsKey(to), value);
  fsRemove(fsKey(from));
}

export function unlinkSync(path: string): void {
  fsRemove(fsKey(path));
}

/** Копирование — тем же хранилищем. */
export function copyFileSync(from: string, to: string): void {
  const value = fsRead(fsKey(from));
  if (value == null) {
    throw new Error(noFs(`файл «${from}» не найден`));
  }
  fsWrite(fsKey(to), value);
}

/** Обход каталога в браузере невозможен — файлы плоские, без дерева. */
export function readdirSync(path: string): string[] {
  void path;
  return [];
}

/** Права доступа — понятие ОС, у вкладки их нет. */
export function chmodSync(_path: string, _mode?: unknown): void {
  /* прав доступа в браузере нет */
}

/** Временный каталог в браузере не завести: все файлы — в хранилище профиля. */
export function mkdtempSync(prefix: string): string {
  return `${prefix}${Math.random().toString(36).slice(2, 10)}`;
}

/** Свойства файла — из хранилища. */
export function statSync(path: string): { size: number; mtimeMs: number; isFile: () => boolean; isDirectory: () => boolean } {
  const info = fsStat(fsKey(path));
  if (info == null) {
    throw new Error(noFs(`«${path}» недоступен`));
  }
  return { ...info, isFile: () => true, isDirectory: () => false };
}

/** Потоки файлов в браузере недоступны: файловой системы нет. */
export function createReadStream(_path: string): never {
  throw new Error(noFs('поток чтения файла'));
}

export function createWriteStream(_path: string): never {
  throw new Error(noFs('поток записи файла'));
}

/** `fs.promises` — тот же асинхронный API, что и `node:fs/promises`. */
export const promises = {
  access: async (path: string): Promise<void> => {
    if (fsStat(fsKey(path)) == null) throw new Error(noFs(`«${path}» недоступен`));
  },
  appendFile: async (path: string, data: string): Promise<void> => {
    appendFileSync(path, data);
  },
  copyFile: async (from: string, to: string): Promise<void> => {
    copyFileSync(from, to);
  },
  mkdir: async (path: string): Promise<void> => {
    void path;
  },
  mkdtemp: async (prefix: string): Promise<string> => mkdtempSync(prefix),
  open: async (): Promise<never> => {
    throw new Error(noFs('открытие файла на чтение/запись'));
  },
  readdir: async (path: string): Promise<string[]> => readdirSync(path),
  readFile: async (path: string): Promise<string> => readFileSync(path),
  rm: async (path: string): Promise<void> => {
    fsRemove(fsKey(path));
  },
  stat: async (path: string): Promise<{ size: number; mtimeMs: number; isFile: () => boolean; isDirectory: () => boolean }> =>
    statSync(path),
  unlink: async (path: string): Promise<void> => {
    fsRemove(fsKey(path));
  },
  writeFile: async (path: string, data: string): Promise<void> => {
    writeFileSync(path, data);
  },
};

export default {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  rmSync,
  renameSync,
  unlinkSync,
  copyFileSync,
  readdirSync,
  chmodSync,
  mkdtempSync,
  statSync,
  createReadStream,
  createWriteStream,
  promises,
};
