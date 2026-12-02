import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SyncTableName } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

/**
 * Сторож полноты потоков синхронизации: у КАЖДОЙ таблицы контракта есть поток.
 *
 * Промт КАРМАНА #883, п.9: «составить полный список таблиц с пометкой “идёт /
 * не идёт / только в одну сторону”, и каждая неучтённая таблица разобрана».
 * Проверка по факту, а не по памяти: таблица без потока — это строка, которая
 * молча не едет никуда, и заметить это можно только на выборочной сверке.
 *
 * Три признака потока проверяются по исходникам:
 *  - сервер отдаёт таблицу в pull — запись в реестре `shared/src/sync/registry.ts`;
 *  - клиент умеет её разобрать — `case` в `applyPulledChanges`;
 *  - клиент её шлёт — `await add(SyncTableName.X, …)` в `collectPending`.
 *
 * По исходникам, а не импортом: `applyPushBatch` тянет половину приложения (тот
 * же приём, что в `syncTableAppliers.guard.test.ts` и `pullApplyCoverage`).
 */
const SERVICE = readFileSync(fileURLToPath(new URL('../syncService.ts', import.meta.url)), 'utf8');
const REGISTRY = readFileSync(fileURLToPath(new URL('../../../../../shared/src/sync/registry.ts', import.meta.url)), 'utf8');

const KEYS = Object.keys(SyncTableName).filter((k) => Number.isNaN(Number(k)));

/** Таблицы, которые сервер публикует в pull (запись в реестре). */
function serverPublished(): Set<string> {
  const out = new Set<string>();
  const entryRe = /syncName:\s*SyncTableName\.(\w+),/g;
  for (const m of REGISTRY.matchAll(entryRe)) {
    const key = m[1];
    if (key) out.add(key);
  }
  return out;
}

/** Таблицы, которые клиент разбирает в pull (`case` в applyPulledChanges). */
function clientPulls(): Set<string> {
  const start = SERVICE.indexOf('for (const item of parsedChanges) {');
  const end = SERVICE.indexOf('function isNewerRow(', start);
  const out = new Set<string>();
  for (const m of SERVICE.slice(start, end).matchAll(/case SyncTableName\.(\w+):/g)) {
    const key = m[1];
    if (key) out.add(key);
  }
  return out;
}

/** Таблицы, которые клиент кладёт в push-батч (`await add(SyncTableName.X, …)`). */
function clientPushes(): Set<string> {
  const out = new Set<string>();
  for (const m of SERVICE.matchAll(/await add\(SyncTableName\.(\w+),/g)) {
    const key = m[1];
    if (key) out.add(key);
  }
  return out;
}

describe('у каждой таблицы контракта есть поток', () => {
  const published = serverPublished();
  const pulled = clientPulls();
  const pushed = clientPushes();

  it('сторож вообще нашёл таблицы во всех трёх потоках (иначе проверка пустая)', () => {
    expect(published.size).toBeGreaterThan(30);
    expect(pulled.size).toBeGreaterThan(30);
    expect(pushed.size).toBeGreaterThan(10);
  });

  it('сервер публикует каждую таблицу контракта — нет «мёртвой» в контракте', () => {
    const missing = KEYS.filter((k) => !published.has(k));
    expect(
      missing,
      `в контракте есть таблицы, которых сервер не публикует: ${missing.join(', ')} — их строки не доедут до парка`,
    ).toEqual([]);
  });

  it('клиент разбирает в pull каждую опубликованную таблицу — нет «дыры» в разборе', () => {
    const missing = [...published].filter((k) => !pulled.has(k));
    expect(
      missing,
      `клиент не разбирает в pull: ${missing.join(', ')} — строки этих таблиц молча исчезнут, а курсор уедет вперёд`,
    ).toEqual([]);
  });

  it('клиент шлёт только те таблицы, которые сервер принимает — и ни одной лишней', () => {
    // Клиент шлёт ⇒ у таблицы должен быть обработчик на сервере. Без него строка
    // ложится в журнал и до таблицы не доезжает (приёмка PR #2286, реестр номеров РМЗ).
    const notAccepted = [...pushed].filter((k) => !published.has(k));
    expect(
      notAccepted,
      `клиент шлёт таблицы, которых нет в реестре сервера: ${notAccepted.join(', ')} — их строки некуда применить`,
    ).toEqual([]);
  });

  it('каждая таблица контракта хоть куда-то едет (поток не пустой)', () => {
    const nowhere = KEYS.filter((k) => !published.has(k) && !pushed.has(k));
    expect(
      nowhere,
      `таблицы контракта без потока: ${nowhere.join(', ')} — их строки не уезжают никуда`,
    ).toEqual([]);
  });

  it('направление потока посчитано и совпадает с ожидаемым раскладом', () => {
    // Расклад меняется вместе с кодом — это НЕ ошибка само по себе, но молча
    // меняться не должен: число «обе стороны» публикуется в разборе промта.
    const both = KEYS.filter((k) => published.has(k) && pushed.has(k));
    const serverOnly = KEYS.filter((k) => published.has(k) && !pushed.has(k));
    expect(both.length + serverOnly.length).toBe(KEYS.length);
    expect(both.length, 'таблиц «обе стороны» стало сильно меньше — проверьте карту владения').toBeGreaterThanOrEqual(15);
    expect(serverOnly.length).toBeGreaterThanOrEqual(30);
  });
});
