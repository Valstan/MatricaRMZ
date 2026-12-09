// Шим 'node:fs/promises' для БРАУЗЕРА.
//
// Асинхронный twin `nodeFs.ts`: те же возможности (служебные файлы программы в
// хранилище браузера), тот же честный отказ на «нет файловой системы», те же
// ключи ⇒ один дом правила.
//
// ОБРАЗЕЦ: `android-app/src/shims/nodeFsPromises.ts` (планшет).

import { fsKey, fsRead, fsRemove, fsStat, fsWrite } from '../../shims/fsStore.js';

export async function readFile(path: string): Promise<string> {
  const value = fsRead(fsKey(path));
  if (value == null) {
    throw new Error(
      `в браузере нет файловой системы: файл «${path}» недоступен (служебные файлы программы лежат в хранилище браузера)`,
    );
  }
  return value;
}

export async function writeFile(path: string, data: string | Uint8Array): Promise<void> {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  fsWrite(fsKey(path), text);
}

export async function rm(path: string, _options?: unknown): Promise<void> {
  fsRemove(fsKey(path));
}

export async function mkdir(path: string, _options?: unknown): Promise<void> {
  void path;
}

export async function rename(from: string, to: string): Promise<void> {
  const value = fsRead(fsKey(from));
  if (value == null) {
    throw new Error(`в браузере нет файловой системы: файл «${from}» не найден`);
  }
  fsWrite(fsKey(to), value);
  fsRemove(fsKey(from));
}

export async function unlink(path: string): Promise<void> {
  fsRemove(fsKey(path));
}

export async function readdir(path: string): Promise<string[]> {
  void path;
  return [];
}

export async function stat(path: string): Promise<{ size: number; mtimeMs: number; isFile: () => boolean; isDirectory: () => boolean }> {
  const info = fsStat(fsKey(path));
  if (info == null) {
    throw new Error(`в браузере нет файловой системы: «${path}» недоступен`);
  }
  return { ...info, isFile: () => true, isDirectory: () => false };
}

export default { readFile, writeFile, rm, mkdir, rename, unlink, readdir, stat };
