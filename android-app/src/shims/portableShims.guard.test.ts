import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { androidShims } from '../../shimsPlugin.js';

// Сторож поверхности шимов планшетного порта.
//
// Планшет тянет в бандл НАСТОЯЩИЕ модули main-процесса Electron-клиента
// (`android-app/src/core/ipcWiring.ts`), а платформенное — через шимы
// (`android-app/shimsPlugin.ts`). Если портированный модуль возьмёт API, которого
// в шиме нет, сборка планшета падает на rollup: «X is not exported by …».
//
// Так и случилось 23.11.2026 (PR #1974): канал «показать файл выгрузки» в
// `ipc/register/authAndSync.ts` взял `existsSync` из 'node:fs' и `shell` из
// 'electron' — и гейт сборки APK покраснел. Класс дефекта ловится и без CI:
// этот сторож проверяет, что поверхность шимов покрывает всё, что портированные
// модули реально импортируют.
//
// ДВА УРОВНЯ. Первый — сами модули, которые планшет регистрирует явно. Второй —
// их ЗАМКНУТЫЙ НАБОР: модули main, до которых планшет дотягивается по
// относительным импортам. Второй уровень добавлен 14.12.2026: экран «Карта
// функций» позвал `readFileSync` из 'node:fs' не в самом `ipc/register/*`, а в
// сервисе, который тот тянет, — и сборка APK покраснела уже после merge-кандидата
// (CI-прогон 49340349879). Проверка «модули, которые планшет регистрирует» этот
// случай не видела: она смотрела только на верхний уровень.
//
// ГРАНИЦА ОБХОДА. Модуль, который шим ПОДМЕНЯЕТ (netFetch, fileService,
// sessionSidecarStore, localMiniMaxService, utils/logger, sync/e2eCrypto,
// watchdogHandshakeService, clientRemovalService), в бандл планшета не попадает
// — вместо него едет шим. Поэтому обход идёт по результату подмены, а не по
// исходникам: иначе сторож ругался бы на модули, которых в сборке нет.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const wiringPath = resolve(here, '../core/ipcWiring.ts');
const shimPlugin = androidShims({ target: 'browser' });

/** Корень портированного слоя: всё, что тянет планшет, живёт в main-процессе. */
const mainRoot = resolve(repoRoot, 'electron-app/src/main');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

/** posix-вид пути — как его ждёт шим (`norm(importer).startsWith(...)`). */
function posix(p: string): string {
  return p.replace(/\\/g, '/');
}

/** Имя из части списка ИМПОРТОВ: `type X`, `X as Y` → `X` (берём до `as`). */
function importedName(part: string): string {
  return (part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0] ?? '').trim();
}

/** Имя из части списка ЭКСПОРТОВ: `X as Y` → `Y` (берём после `as`). */
function exportedName(part: string): string {
  const cleaned = part.trim().replace(/^type\s+/, '');
  const parts = cleaned.split(/\s+as\s+/);
  return (parts[parts.length - 1] ?? '').trim();
}

/** Имена, экспортируемые модулем (без default). */
function exportedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const m of text.matchAll(/export\s+(?:async\s+)?(?:const|function|class|let|var)\s+([A-Za-z0-9_$]+)/g)) {
    names.add(m[1] as string);
  }
  for (const m of text.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] as string).split(',')) {
      const name = exportedName(part);
      if (name) names.add(name);
    }
  }
  return names;
}

/**
 * Именованные импорты файла по спецификатору.
 *
 * Регекс « tempered dot»: между `import` и `from` не может быть другого
 * `import` — иначе один оператор всасывает в себя соседние.
 */
function namedImports(text: string, specifier: string): string[] {
  const out: string[] = [];
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `\\bimport\\s+(?!type\\b)((?:(?!import\\s)[\\s\\S])*?)\\s+from\\s*['"]${escaped}['"]`,
    'g',
  );
  for (const m of text.matchAll(re)) {
    const clause = m[1] as string;
    const brace = clause.match(/\{([\s\S]*)\}/);
    if (!brace) continue;
    for (const part of (brace[1] as string).split(',')) {
      const name = importedName(part);
      if (name) out.push(name);
    }
  }
  return out;
}

/** Спецификаторы 'node:*', из которых модуль берёт именованные импорты. */
function nodeSpecifiers(text: string): string[] {
  const out = new Set<string>();
  const re = /\bimport\s+(?!type\b)((?:(?!import\\s)[\\s\\S])*?)\s+from\s*['"](node:[^'"]+)['"]/g;
  for (const m of text.matchAll(re)) {
    const clause = m[1] as string;
    if (!clause.includes('{')) continue; // namespace-импорт имена не проверяет
    out.add(m[2] as string);
  }
  return [...out];
}

/** Относительные спецификаторы модуля (`./x.js`, `../y/z.js`). */
function relativeSpecifiers(text: string): string[] {
  const out = new Set<string>();
  const re = /\bfrom\s*['"](\.[^'"]+)['"]/g;
  for (const m of text.matchAll(re)) out.add(m[1] as string);
  return [...out];
}

/**
 * Файл, на который указывает относительный импорт.
 *
 * Импорты в проекте пишутся с расширением `.js` (ESM), а на диске лежит `.ts` —
 * поэтому пробуем оба написания. `.tsx` — для файлов с JSX (в main-процессе их
 * нет, но правило не должно ломаться на них).
 */
function resolveRelativeImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    `${base}.tsx`,
    base,
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // такого файла нет — пробуем следующий вариант
    }
  }
  return null;
}

/** Модули main-процесса, которые планшет регистрирует явно. */
function wiredMainModules(): string[] {
  const text = read(wiringPath);
  const out: string[] = [];
  for (const m of text.matchAll(/from\s*['"]([^'"]*electron-app\/src\/main\/[^'"]+)['"]/g)) {
    const spec = m[1] as string;
    out.push(resolve(repoRoot, 'android-app/src/core', spec).replace(/\.js$/, '.ts'));
  }
  return [...new Set(out)];
}

/**
 * ЗАМКНУТЫЙ НАБОР портированных модулей: всё, что планшет тянет по относительным
 * импортам от модулей верхнего уровня.
 *
 * Граница — `electron-app/src/main`: остальное (пакеты `shared`, `client-core`)
 * проверяется своими сборками.
 */
function portedMainClosure(): string[] {
  const seen = new Set<string>();
  const queue = wiredMainModules();
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    let text: string;
    try {
      text = read(file);
    } catch {
      continue;
    }
    for (const spec of relativeSpecifiers(text)) {
      // Подмена важнее исходника: заменённый модуль в бандл не попадает.
      const redirected = shimPlugin.resolveId(spec, posix(file));
      if (redirected) {
        if (redirected.startsWith(mainRoot) && !seen.has(redirected)) queue.push(redirected);
        continue;
      }
      const resolved = resolveRelativeImport(file, spec);
      if (!resolved) continue;
      if (!resolved.startsWith(mainRoot)) continue;
      if (seen.has(resolved)) continue;
      queue.push(resolved);
    }
  }
  return [...seen];
}

/** Имена, которых шим не отдаёт, для одного набора файлов. */
function uncoveredNodeImports(files: string[]): string[] {
  const uncovered: string[] = [];
  for (const file of files) {
    const text = read(file);
    for (const specifier of nodeSpecifiers(text)) {
      const shimPath = shimPlugin.resolveId(specifier, posix(file));
      if (!shimPath) {
        uncovered.push(`${file}: ${specifier} (шима нет)`);
        continue;
      }
      const shimExports = exportedNames(read(shimPath));
      for (const name of namedImports(text, specifier)) {
        if (!shimExports.has(name)) uncovered.push(`${file}: ${specifier} → ${name}`);
      }
    }
  }
  return uncovered;
}

describe('поверхность шимов покрывает то, что тянет планшет', () => {
  it('модули, которые планшет регистрирует, найдены', () => {
    expect(wiredMainModules().length).toBeGreaterThan(10);
  });

  it('каждый именованный импорт из electron закрыт шимом', () => {
    const shimPath = shimPlugin.resolveId('electron', undefined);
    expect(shimPath, 'шим electron не найден').toBeTruthy();
    const shimExports = exportedNames(read(shimPath as string));

    const uncovered: string[] = [];
    for (const file of wiredMainModules()) {
      const text = read(file);
      for (const name of namedImports(text, 'electron')) {
        if (!shimExports.has(name)) uncovered.push(`${file}: electron.${name}`);
      }
    }
    expect(uncovered, 'шим electron не покрывает импорты портированных модулей').toEqual([]);
  });

  it('каждый именованный импорт из node:* закрыт шимом', () => {
    const uncovered = uncoveredNodeImports(wiredMainModules());
    expect(uncovered, 'шим node:* не покрывает импорты портированных модулей').toEqual([]);
  });

  it(
    'замкнутый набор портированных модулей тоже закрыт шимами',
    () => {
      const files = portedMainClosure();
      expect(files.length, 'замкнутый набор пуст — сторож молчал бы').toBeGreaterThan(
        wiredMainModules().length,
      );
      // Сервис карты функций ОБЯЗАН быть в наборе: именно он ломал сборку APK
      // прямым 'node:fs' (14.12.2026, CI 49340349879). Если бы он выпал из обхода,
      // сторож молчал бы на том самом случае, ради которого добавлен.
      expect(
        files.some((f) => /featureMapService\.ts$/.test(f)),
        'сервис карты функций не попал в замкнутый набор — сторож молчал бы',
      ).toBe(true);

      const uncovered = uncoveredNodeImports(files);
      expect(
        uncovered,
        'шим node:* не покрывает импорты ЗАМКНУТОГО набора портированных модулей',
      ).toEqual([]);
    },
    60_000,
  );
});
