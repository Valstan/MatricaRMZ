// Шим 'node:fs' для БРАУЗЕРА.
//
// У браузера нет диска. Файлы программы (снимки, выгрузки, папка данных)
// живут в хранилище браузера — тем же хранилищем, что и на планшете
// (`client-core/src/shims/fsStore.ts`, localStorage).
//
// ЧТО ЗДЕСЬ. Только служебные файлы программы, которые main-сервисы читают и
// пишут синхронно. БОЛЬШОЕ (реплика БД, фото вложений) идёт через OPFS-адаптер
// БД (client-core/src/sqlite/webSqlite.ts) и файловый домен браузера (этап 4.4
// плана) — здесь только мелочь.
//
// ЧЕСТНОСТЬ. Путь, который нельзя записать, — ложь: `writeFileSync` на
// «/web/…» отвечает «файловой системы нет», а не «создал файл».
//
// ОБРАЗЕЦ: `android-app/src/shims/nodeFs.ts` (планшет) — тот же приём, то же
// хранилище. Ключи совпадают ⇒ один дом правила.

import { fsKey, fsRead, fsRemove, fsStat, fsWrite } from '../../shims/fsStore.js';

export function existsSync(path: string): boolean {
  return fsStat(fsKey(path)) != null;
}

export function readFileSync(path: string, _encoding?: string): string {
  const value = fsRead(fsKey(path));
  if (value == null) {
    throw new Error(
      `в браузере нет файловой системы: файл «${path}» недоступен (служебные файлы программы лежат в хранилище браузера)`,
    );
  }
  return value;
}

export function writeFileSync(path: string, data: string | Uint8Array): void {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  fsWrite(fsKey(path), text);
}

export function mkdirSync(_path: string, _options?: unknown): void {
  // Каталогов в браузере нет: иерархия виртуальная (префикс пути и есть
  // «каталог»), поэтому создавать нечего.
}

export function rmSync(path: string, _options?: unknown): void {
  fsRemove(fsKey(path));
}

export function renameSync(from: string, to: string): void {
  const value = fsRead(fsKey(from));
  if (value == null) {
    throw new Error(`в браузере нет файловой системы: файл «${from}» не найден`);
  }
  fsWrite(fsKey(to), value);
  fsRemove(fsKey(from));
}

export function unlinkSync(path: string): void {
  fsRemove(fsKey(path));
}

export function readdirSync(path: string): string[] {
  // Обхода каталогов в браузере нет. Вызовы, которым нужен реальный перебор
  // (поиск по файлам, папки источников), в вебе отказывают по карте отказов
  // (домены Files / FileSearch) — с причиной.
  void path;
  return [];
}

export default {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  renameSync,
  unlinkSync,
  readdirSync,
};
