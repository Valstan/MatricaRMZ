import { existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  MIN_WORKERS_PER_SUITE,
  MONOREPO_SUITE_COUNT,
  resolveVitestMaxWorkers,
} from '../../../../scripts/test/vitestWorkers';

/**
 * Сторож изоляции тестов монорепо (промт КАРМАНА #278).
 *
 * Что произошло. `corepack pnpm -r test` поднимает разом пять наборов тестов
 * (`shared`, `client-core`, `android-app`, `backend-api`, `electron-app`). Каждый набор — свой
 * процесс vitest со своим пулом воркеров, и по умолчанию vitest sizing'ит этот пул
 * под **всю машину**. Итог: пять наборов × (ядра − 1) воркеров на 4 физических
 * ядрах — перебор в несколько раз.
 *
 * Что при этом блокировалось. Общий для наборов ресурс — процессорное время на
 * transform/import модулей (замеры на PC79: `backend-api` одиночно — 54.8 с,
 * transform 32 с, import 248 с, зелёный; в монорепо-прогоне — 161 с, transform
 * 191 с, import 686 с, четыре красных файла). Краснели те тесты, чей бюджет
 * времени уходил на ожидание загрузки модулей или на обход дерева исходников.
 *
 * Что отсюда следует и что проверяет этот сторож:
 *
 *  1. **Бюджет воркеров берётся из общего места.** Каждый набор получает свою
 *     долю машины, а не всю машину. Снять ограничение = вернуть перебор, поэтому
 *     сторож следит и за конфигами наборов, и за самой формулой бюджета.
 *  2. **Загрузка модулей — вне измеряемой части.** `await import(...)` внутри тела
 *     теста или хука означает, что тест измеряет загрузку, а не свою проверку.
 *  3. **Подготовка — вне измеряемой части.** Обход дерева исходников и чтение
 *     файлов внутри тела теста — это работа, размер которой зависит от машины и
 *     от того, кто ещё читает диск в этот момент.
 *
 * Правила 2 и 3 проверяются текстом исходника: если кто-то вернёт загрузку или
 * подготовку в тело теста, сторож покраснеет.
 */

const REPO = resolve(__dirname, '../../../..');

/** Наборы тестов монорепо: столько процессов vitest поднимает `pnpm -r test` разом. */
const PACKAGES_WITH_TESTS = [
  'shared',
  'client-core',
  'android-app',
  'backend-api',
  'electron-app',
] as const;

/**
 * Файлы, где загрузка модуля уже была в измеряемой части.
 * Раньше именно эти файлы краснели в монорепо-прогоне по таймауту.
 */
const FRAGILE_FILES = [
  'backend-api/src/ledger/ledgerJournal.test.ts',
  'backend-api/src/tests/diagnosticsAutohealService.test.ts',
  'backend-api/src/tests/forcedUpdateService.test.ts',
  'backend-api/src/tests/pullChangesSince.test.ts',
  'backend-api/src/tests/syncPipelineBotPollAbort.test.ts',
  'electron-app/src/main/services/engineStrictView.test.ts',
  'electron-app/src/main/services/workOrderNumberImmutable.test.ts',
] as const;

/** Сторожи, которые обходят дерево исходников: их скан — тоже подготовка, а не проверка. */
const TREE_SCANNING_FILES = [
  'electron-app/src/main/services/globalModules.guard.test.ts',
  'electron-app/src/main/services/docsMemoryLayout.guard.test.ts',
  'electron-app/src/renderer/src/ui/utils/sharedUiHelpers.guard.test.ts',
  // 10.12.2026: этот сторож обходил дерево `shared/src` трижды — по одному разу на
  // каждый маркер, — и на монорепо-прогоне краснел по таймауту (M246). Скан вынесен
  // на этап импорта файла.
  'shared/src/domain/dateTime.guard.test.ts',
  // 10.12.2026: тот же класс — прогон инструмента по живому репозиторию и обход
  // дерева renderer внутри тела теста. Оба вынесены на этап импорта файла.
  'electron-app/src/main/services/closeSessionCheck.guard.test.ts',
  'electron-app/src/renderer/src/ui/components/buttonsLeft.guard.test.ts',
] as const;

/** Первая строка, с которой начинается измеряемая часть файла (тест или хук). */
const TIMED_MARKER = /^[ \t]*(?:it|test|beforeAll|beforeEach|afterAll|afterEach)\(/gm;

/**
 * Границы тел тестов и хуков — ровно то, что vitest меряет таймаутом.
 *
 * Считаем скобки от открывающей `{` тела до её пары. Именно тело, а не «всё после
 * первого `it(`»: модульный код после блока `describe` — подготовка, и она в
 * измеряемую часть не входит.
 */
function timedBodies(text: string): Array<{ start: number; end: number }> {
  const bodies: Array<{ start: number; end: number }> = [];
  TIMED_MARKER.lastIndex = 0;
  let match: RegExpExecArray | null = TIMED_MARKER.exec(text);
  while (match !== null) {
    const open = text.indexOf('{', match.index);
    if (open < 0) break;
    let depth = 0;
    let end = text.length;
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    bodies.push({ start: open, end });
    TIMED_MARKER.lastIndex = end;
    match = TIMED_MARKER.exec(text);
  }
  return bodies;
}

/** Что найдено в измеряемой части файла (тела тестов и хуков). */
function inTimedBodies(rel: string, pattern: RegExp): string[] {
  const text = readRepo(rel);
  const hits: string[] = [];
  for (const body of timedBodies(text)) {
    const slice = text.slice(body.start, body.end);
    hits.push(...(slice.match(pattern) ?? []));
  }
  return hits;
}

function readRepo(rel: string): string {
  return readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
}

describe('изоляция тестов монорепо: общий ресурс не вернётся', () => {
  it('наборов с тестами ровно столько, сколько делит машину бюджет воркеров', () => {
    // Появился пятый набор с тестами — делитель бюджета (MONOREPO_SUITE_COUNT)
    // обязан поехать вместе с ним, иначе перебор вернётся молча.
    const withTests = readdirSync(resolve(REPO), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .filter((entry) => existsSync(join(REPO, entry.name, 'package.json')))
      .filter((entry) => {
        const pkg = JSON.parse(readFileSync(join(REPO, entry.name, 'package.json'), 'utf8')) as {
          scripts?: Record<string, string>;
        };
        return Boolean(pkg.scripts?.test);
      })
      .map((entry) => entry.name)
      .sort();
    expect(withTests).toEqual([...PACKAGES_WITH_TESTS].sort());
    expect(MONOREPO_SUITE_COUNT, 'делитель бюджета воркеров разошёлся с числом наборов').toBe(
      withTests.length,
    );
  });

  it('каждый набор берёт бюджет воркеров из общего места, а не из своей головы', () => {
    for (const pkg of PACKAGES_WITH_TESTS) {
      const config = readRepo(`${pkg}/vitest.config.ts`);
      expect(
        config,
        `${pkg}/vitest.config.ts не берёт бюджет воркеров из scripts/test/vitestWorkers — пул вернётся к «на всю машину»`,
      ).toContain('resolveVitestMaxWorkers');
      expect(
        config,
        `${pkg}/vitest.config.ts задаёт maxWorkers числом — общий бюджет обойдён`,
      ).not.toMatch(/maxWorkers:\s*\d/);
    }
  });

  it('бюджет воркеров — доля машины, а не вся машина', () => {
    const cores =
      typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    const budget = resolveVitestMaxWorkers();
    expect(budget, 'бюджет воркеров должен быть не меньше минимума').toBeGreaterThanOrEqual(
      MIN_WORKERS_PER_SUITE,
    );
    expect(budget, 'бюджет воркеров посчитан по другой формуле — перебор может вернуться').toBe(
      Math.max(MIN_WORKERS_PER_SUITE, Math.floor(cores / MONOREPO_SUITE_COUNT)),
    );
    // Ни один набор не должен забирать больше половины машины: остальные
    // наборы в монорепо-прогоне делят с ним одни и те же ядра.
    expect(budget).toBeLessThanOrEqual(Math.max(MIN_WORKERS_PER_SUITE, Math.floor(cores / 2)));
  });

  it('загрузка модулей не стоит внутри измеряемой части теста', () => {
    for (const rel of FRAGILE_FILES) {
      expect(
        inTimedBodies(rel, /await import\(/g),
        `${rel}: загрузка модуля вернулась в тело теста — тест снова будет мерить загрузку, а не свою проверку`,
      ).toEqual([]);
    }
  });

  it('обход дерева исходников не стоит внутри измеряемой части теста', () => {
    for (const rel of TREE_SCANNING_FILES) {
      expect(
        inTimedBodies(rel, /listFiles\(/g),
        `${rel}: обход дерева вернулся в тело теста — гейт снова будет мерить скорость машины`,
      ).toEqual([]);
    }
  });

  it('подготовка (чтение файлов) не стоит внутри измеряемой части теста', () => {
    for (const rel of TREE_SCANNING_FILES) {
      expect(
        inTimedBodies(rel, /readFileSync\(/g),
        `${rel}: файл читается прямо в теле теста — подготовку надо вынести из измеряемой части`,
      ).toEqual([]);
    }
  });
});
