// Шим 'node:fs/promises' для БРАУЗЕРА.
//
// Асинхронный twin `nodeFs.ts`: те же возможности (служебные файлы программы в
// хранилище браузера), тот же честный отказ на «нет файловой системы», те же
// ключи ⇒ один дом правила.
//
// ОБРАЗЕЦ: `android-app/src/shims/nodeFsPromises.ts` (планшет).

import { fsKey, fsRead, fsRemove, fsStat, fsWrite } from '../../shims/fsStore.js';

function noFs(what: string): string {
  return `в браузере нет файловой системы: ${what}`;
}

export async function access(path: string): Promise<void> {
  if (fsStat(fsKey(path)) == null) {
    throw new Error(noFs(`«${path}» недоступен`));
  }
}

export async function readFile(path: string): Promise<string> {
  const value = fsRead(fsKey(path));
  if (value == null) {
    throw new Error(noFs(`файл «${path}» недоступен (служебные файлы программы лежат в хранилище браузера)`));
  }
  return value;
}

export async function writeFile(path: string, data: string | Uint8Array): Promise<void> {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  fsWrite(fsKey(path), text);
}

export async function appendFile(path: string, data: string | Uint8Array): Promise<void> {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  fsWrite(fsKey(path), (fsRead(fsKey(path)) ?? '') + text);
}

export async function copyFile(from: string, to: string): Promise<void> {
  const value = fsRead(fsKey(from));
  if (value == null) {
    throw new Error(noFs(`файл «${from}» не найден`));
  }
  fsWrite(fsKey(to), value);
}

export async function rm(path: string, _options?: unknown): Promise<void> {
  fsRemove(fsKey(path));
}

export async function unlink(path: string): Promise<void> {
  fsRemove(fsKey(path));
}

export async function mkdir(path: string, _options?: unknown): Promise<void> {
  void path;
}

export async function mkdtemp(prefix: string): Promise<string> {
  return `${prefix}${Math.random().toString(36).slice(2, 10)}`;
}

export async function readdir(path: string): Promise<string[]> {
  void path;
  return [];
}

export async function stat(path: string): Promise<{ size: number; mtimeMs: number; isFile: () => boolean; isDirectory: () => boolean }> {
  const info = fsStat(fsKey(path));
  if (info == null) {
    throw new Error(noFs(`«${path}» недоступен`));
  }
  return { ...info, isFile: () => true, isDirectory: () => false };
}

/** Открытие файла на чтение/запись — в браузере файловой системы нет. */
export async function open(): Promise<never> {
  throw new Error(noFs('открытие файла на чтение/запись'));
}

export default {
  access,
  readFile,
  writeFile,
  appendFile,
  copyFile,
  rm,
  unlink,
  mkdir,
  mkdtemp,
  readdir,
  stat,
  open,
};
