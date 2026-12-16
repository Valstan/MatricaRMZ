import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож «своих копий» для доменных правил даты и времени.
 *
 * Нормализация метки времени и календарный день по Москве были написаны в домене
 * пятнадцать раз (девять копий нормализации и шесть копий московского дня/даты).
 * Правка правила доезжала только до того файла, где её поправили: гейт дублей
 * этапов считал день по Москве, нарядный отчёт — по-другому, а «Мои отчёты»
 * сравнивали даты третьим способом.
 *
 * Сторож проверяет четыре вещи:
 *  1. **Копий больше нет** — каноническое тело каждого правила живёт ровно в одном
 *     файле общего слоя, а в остальных файлах `shared/src` таких тел нет;
 *  2. **Домен берёт общее** — файлы, где правило переехало, импортируют общий модуль;
 *  3. **Смысл не поехал** — варианты с ДРУГИМ поведением (день для ключа склейки
 *     карточек, дата в локальной зоне машины, сортируемый вид дня) остались на своих
 *     местах.
 */

/** Весь общий слой — где ищем свежие копии. */
const SHARED_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** Каталог доменных правил — где живут сами правила и их вызывающие. */
const DOMAIN_ROOT = resolve(SHARED_ROOT, 'domain');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);

/** Каноническое тело правила — маркер, по которому ищутся свежие копии. */
const CANONICAL = [
  {
    id: 'нормализация метки времени (строго)',
    marker: "typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null",
    owner: 'domain/dateTime.ts',
  },
  {
    id: 'нормализация метки времени (мягко)',
    marker: 'const n = Number(value ?? 0);',
    owner: 'domain/dateTime.ts',
  },
  {
    id: 'московский календарный день',
    marker: 'MSK_DAY_FORMAT.format(new Date(ts));',
    owner: 'domain/dateTime.ts',
  },
];

function listFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return relative(SHARED_ROOT, file).replace(/\\/g, '/');
}

function readDomain(fileRel: string): string {
  return readFileSync(resolve(DOMAIN_ROOT, fileRel), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Исходники общего слоя читаются ОДИН раз — на этапе импорта файла, а не внутри теста.
 *
 * Почему: поиск копий обходит дерево и читает сотни файлов. Это ПОДГОТОВКА данных к
 * проверке, а не сама проверка, но внутри тела теста она попадала в его бюджет времени:
 * на монорепо-прогоне (`pnpm -r test`, четыре набора тестов разом) гейт краснел по
 * таймауту в 5000 мс ровно на этом месте — при том, что в одиночку проходит за ~2 с.
 * Тот же приём, что в `electron-app/src/main/services/globalModules.guard.test.ts`
 * («копии собраны ОДИН раз — на этапе импорта файла»).
 */
const SOURCE_FILES: { rel: string; text: string }[] = listFiles(SHARED_ROOT)
  .filter((file) => !/\.test\.tsx?$/.test(file))
  .map((file) => ({ rel: rel(file), text: readFileSync(file, 'utf8').replace(/\r\n/g, '\n') }));

/** Где в общем слое встречается кусок кода (тесты-образцы не считаются). */
function filesWith(marker: string): string[] {
  return SOURCE_FILES.filter((file) => file.text.includes(marker))
    .map((file) => file.rel)
    .sort();
}

/** Файлы домена, где правило переехало на общий модуль. */
const CALLERS = [
  'actStages.ts',
  'contractListFacets.ts',
  'counterpartyListFacets.ts',
  'employeeListFacets.ts',
  'engineFactoryStage.ts',
  'engineListFacets.ts',
  'reportFilterSummary.ts',
];

/** Файлы домена, где правило переехало на общий модуль (мягкий вариант). */
const LOOSE_CALLERS = ['engineReclamation.ts', 'engineReclamations.ts', 'engineVisits.ts'];

/** Файлы домена, где московская дата переехала на общий модуль. */
const DATE_CALLERS = ['customReport.ts', 'workOrder.ts', 'workOrdersReport.ts'];

/** Отчётные файлы, где дата-время переехало на общий модуль. */
const REPORT_CALLERS = ['pendingExport.ts', 'stuckPending.ts'];

describe('общие правила даты и времени — копий больше нет', () => {
  for (const zone of CANONICAL) {
    it(`${zone.id}: тело живёт только в ${zone.owner}`, () => {
      const found = filesWith(zone.marker);
      expect(
        found,
        `появилась своя копия «${zone.id}»: ${found.join(', ')} — бери общий модуль (${zone.owner})`,
      ).toEqual([zone.owner]);
    });
  }

  it('домен берёт нормализацию метки времени из общего модуля', () => {
    for (const file of CALLERS) {
      const source = readDomain(file);
      expect(source, `${file} не импортирует общий модуль даты`).toContain("from './dateTime.js'");
      expect(source, `${file} снова объявляет свой нормализатор метки времени`).not.toMatch(
        /function\s+(dateMs|asEventMs)\s*\(/,
      );
    }
  });

  it('рекламации и заезды берут мягкий вариант — их поведение прежнее', () => {
    for (const file of LOOSE_CALLERS) {
      const source = readDomain(file);
      expect(source, `${file} не импортирует общий модуль даты`).toContain("from './dateTime.js'");
      expect(source, `${file} снова объявляет свой нормализатор метки времени`).not.toMatch(/function\s+ms\s*\(/);
      expect(source, `${file} не берёт мягкий вариант правила`).toContain('timestampMsLoose');
    }
  });

  it('московская дата и дата-время берутся из общего модуля', () => {
    for (const file of [...DATE_CALLERS, ...REPORT_CALLERS]) {
      const source = readDomain(file);
      expect(source, `${file} не импортирует общий модуль даты`).toContain("from './dateTime.js'");
      expect(source, `${file} снова объявляет свой московский форматтер`).not.toMatch(
        /MOSCOW_DAY_FORMAT|REPORT_TZ/,
      );
    }
  });

  it('в домене не осталось локальных копий правил даты', () => {
    const offenders = SOURCE_FILES.filter((file) => file.rel.startsWith('domain/'))
      .filter((file) =>
        /function\s+(dateMs|asEventMs|fmtMoscowDate|formatAssemblyRefDate|reportDateTime)\s*\(/.test(file.text),
      )
      .map((file) => file.rel.replace(/^domain\//, ''))
      .sort();
    expect(offenders, `в домене снова появились свои копии правил даты: ${offenders.join(', ')}`).toEqual([]);
  });
});

describe('варианты с другим поведением остались на своих местах', () => {
  it('ключ склейки карточек считает день в формате ГГГГ-ММ-ДД — свой вариант на месте', () => {
    // Ключ склейки — это ключ, а не подпись оператору: формат другой, и он намеренный.
    const source = readDomain('employeeCardKey.ts');
    expect(source).toContain("new Intl.DateTimeFormat('en-US'");
    expect(source).toContain("from './dateTime.js'");
  });

  it('сводка фильтров отчёта печатает дату в локальной зоне машины — свой вариант на месте', () => {
    const source = readDomain('reportFilterSummary.ts');
    expect(source).toContain('d.getDate()');
    expect(source).not.toContain('moscowDayKey');
  });

  it('сортируемый вид дня остался локальным', () => {
    const source = readDomain('repairStages.ts');
    expect(source).toContain('export function moscowDaySortKey');
  });
});
