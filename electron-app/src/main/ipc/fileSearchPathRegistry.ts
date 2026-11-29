import { resolve } from 'node:path';

/**
 * Пути файлового поиска, которые выдал MAIN.
 *
 * Модуль «Поиск по файлам» принимал путь ОТ RENDERER и читал файл главным процессом:
 * скомпрометированный renderer (XSS или подмена бандла) просил прочитать любой файл
 * машины — вплоть до ключей SSH. Свой allowlist путей (`pathOriginRegistry`) эти каналы
 * не покрывал: там путь выдаёт диалог загрузки, здесь — список источников оператора.
 *
 * Правило: renderer может ссылаться только на путь, который
 *   1) выбрал оператор через диалог MAIN (`pick` / `pickFolder`), или
 *   2) уже лежит в машинно-локальном списке источников этого пользователя.
 * Всё остальное — отказ. (аудит 2026-11-29, F-D02)
 */

/** Выбрано оператором через диалог — действует, пока путь в списке источников. */
const picked = new Set<string>();

function normalize(p: string): string {
  const abs = resolve(String(p ?? '').trim());
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

/** Путь выдан диалогом выбора MAIN. */
export function rememberPickedSearchPath(filePath: string): void {
  const key = normalize(filePath);
  if (key) picked.add(key);
}

/**
 * Известен ли путь программе.
 *
 * `extra` — пути из машинно-локального списка источников пользователя: они переживают
 * перезапуск, и без них сохранённый список перестал бы работать (диалог уже не вызывали).
 */
export function isKnownSearchPath(filePath: string, extra?: Iterable<string>): boolean {
  const key = normalize(filePath);
  if (!key) return false;
  if (picked.has(key)) return true;
  for (const item of extra ?? []) {
    if (normalize(item) === key) return true;
  }
  return false;
}

/** Только для тестов и диагностики: сколько путей программа знает. */
export function knownSearchPathStats(): { picked: number } {
  return { picked: picked.size };
}
