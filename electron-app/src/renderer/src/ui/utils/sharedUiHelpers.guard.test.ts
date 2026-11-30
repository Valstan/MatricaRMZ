import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож «своих копий» для общих хелперов слоя интерфейса.
 *
 * Печатные блоки карточек и разбор/формат даты были написаны в каждой карточке
 * отдельно (пять, четыре и двадцать с лишним копий). Правка формы печати или разбора
 * даты доезжала только до той карточки, где её поправили, — и это молча разъезжалось.
 *
 * Сторож проверяет две вещи:
 *  1. **Копий больше нет** — каноническое тело общего хелпера живёт ровно в одном файле;
 *  2. **Смысл не поехал** — варианты с ДРУГИМ поведением (полдень вместо полуночи,
 *     нулевая метка как видимая дата, публичный API отчётов) остались на своих местах.
 */

const UI_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);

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
  return relative(UI_ROOT, file).replace(/\\/g, '/');
}

function readUi(fileRel: string): string {
  return readFileSync(resolve(UI_ROOT, fileRel), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Где в слое интерфейса встречается кусок кода (тесты-образцы не считаются).
 *
 * Все маркеры — за один проход по дереву: каждый файл читается с диска ровно
 * один раз. Раньше на каждый маркер делался свой проход (четыре прохода по всему
 * слою интерфейса), и проход стоял внутри теста — на монорепо-прогоне ожидание
 * чтения дерева съедало бюджет теста (промт КАРМАНА #278).
 */
function filesWithAllMarkers(markers: string[]): Map<string, string[]> {
  const found = new Map<string, string[]>(markers.map((marker) => [marker, [] as string[]]));
  for (const file of listFiles(UI_ROOT)) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const content = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    for (const marker of markers) {
      if (content.includes(marker)) found.get(marker)?.push(rel(file));
    }
  }
  for (const list of found.values()) list.sort();
  return found;
}

/** Канонические тела общих хелперов — маркеры, по которым ищутся свежие копии. */
const CANONICAL = [
  {
    id: 'разбор даты из поля ввода (полночь)',
    marker: 'const dt = new Date(y, m - 1, d, 0, 0, 0, 0);',
    owner: 'utils/dateUtils.ts',
  },
  {
    id: 'разбор ISO-даты (полдень)',
    marker: 'const ts = new Date(Number(y), Number(mo) - 1, Number(d), 12, 0, 0, 0).getTime();',
    owner: 'utils/dateUtils.ts',
  },
  {
    id: 'таблица «поле — значение» печати',
    marker: '<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value || \'—\')}</td></tr>',
    owner: 'utils/printPreview.ts',
  },
  {
    id: 'список файлов печати',
    marker: 'return \'<div class="muted">Нет файлов</div>\';',
    owner: 'utils/printPreview.ts',
  },
];

/** Где какой маркер встречается — собрано один раз, на этапе импорта файла. */
const FOUND_BY_MARKER = filesWithAllMarkers(CANONICAL.map((zone) => zone.marker));

/** Карточки, у которых печатные блоки теперь живут в общем модуле. */
const PRINT_CARDS = [
  'pages/ContractDetailsPage.tsx',
  'pages/EmployeeDetailsPage.tsx',
  'pages/EngineDetailsPage.tsx',
  'pages/SupplyRequestDetailsPage.tsx',
  'pages/ToolDetailsPage.tsx',
];

/** Экраны, переведённые на общие разбор и формат даты. */
const DATE_SCREENS = [
  'components/EngineReclamationTab.tsx',
  'components/RepairChecklistPanel.tsx',
  'components/WorkOrderDatesEditor.tsx',
  'pages/AdminPage.tsx',
  'pages/ContractDetailsPage.tsx',
  'pages/EmployeeDetailsPage.tsx',
  'pages/EngineDetailsPage.tsx',
  'pages/PpeCardDetailsPage.tsx',
  'pages/PpeNormsPage.tsx',
  'pages/PpeVacationSchedulePage.tsx',
  'pages/ProductionProgramPage.tsx',
  'pages/ServicePriceOrdersPage.tsx',
  'pages/SupplyRequestDetailsPage.tsx',
  'pages/SupplyToolMovementsPage.tsx',
  'pages/ToolDetailsPage.tsx',
  'pages/WorkOrderDetailsPage.tsx',
  'utils/partEav.ts',
];

/**
 * Разбор по полдню (`T12:00:00`) — другой смысл: смена, приёмка и период наряда
 * приходятся на целый день. Такие копии НЕ сливаются с полуночным разбором.
 */
const NOON_PARSE_FILES = [
  'components/BulkStageAddDialog.tsx',
  'components/EngineBulkIntakeDialog.tsx',
  'components/EngineHistoryFeedPanel.tsx',
  'components/ProductionProgramAddEnginesDialog.tsx',
  'components/WorkOrderDatesEditor.tsx',
];

describe('общие хелперы слоя интерфейса — копий больше нет', () => {
  // Скан дерева интерфейса прочитан выше, на этапе импорта файла: это подготовка
  // данных для проверки, а не сама проверка, и в теле теста он попадал в бюджет
  // времени наравне с проверкой (промт КАРМАНА #278). Что нашлось — проверяется
  // ровно так же, как было.
  for (const zone of CANONICAL) {
    it(`${zone.id}: тело живёт только в ${zone.owner}`, () => {
      const found = FOUND_BY_MARKER.get(zone.marker) ?? [];
      expect(
        found,
        `появилась своя копия «${zone.id}»: ${found.join(', ')} — бери общий модуль (${zone.owner})`,
      ).toEqual([zone.owner]);
    });
  }

  it('карточки не объявляют свои печатные блоки', () => {
    for (const file of PRINT_CARDS) {
      const source = readUi(file);
      expect(source, `${file} снова объявляет свою таблицу «поле — значение»`).not.toContain('function keyValueTable');
      expect(source, `${file} снова объявляет свой список файлов печати`).not.toContain('function fileListHtml');
    }
  });

  it('карточки берут печатные блоки из общего модуля', () => {
    for (const file of PRINT_CARDS) {
      expect(readUi(file), `${file} не импортирует общий модуль печати`).toContain("from '../utils/printPreview.js'");
    }
  });

  it('экраны берут разбор и формат даты из общего модуля', () => {
    for (const file of DATE_SCREENS) {
      const source = readUi(file);
      expect(source, `${file} не ссылается на общие хелперы даты`).toMatch(
        /fromInputDateValue|toInputDateValue|parseIsoDateToMs/,
      );
      expect(source, `${file} не импортирует общий модуль дат`).toContain("dateUtils.js'");
    }
  });

  it('карточка номенклатуры берёт даты через публичный API partEav', () => {
    // `partEav` остался фасадом: имя и поведение прежние, реализация — в `dateUtils`.
    const source = readUi('pages/PartDetailsPage.tsx');
    expect(source).toContain('fromInputDate');
    expect(source).toContain('toInputDate');
    expect(source).toContain("from '../utils/partEav.js'");
  });
});

describe('варианты с другим поведением остались на своих местах', () => {
  it('карточка контракта показывает нулевую метку как дату — свой вариант на месте', () => {
    // Метка 0 — это 1970-01-01; пустое поле здесь хуже даты, поэтому общий хелпер
    // (пустая строка на нуле) в эту карточку не подходит.
    expect(readUi('pages/ContractDetailsPage.tsx')).toContain('if (ms == null || !Number.isFinite(ms)) return \'\';');
  });

  it('разбор по полдню остался локальным там, где день — целая смена', () => {
    for (const file of NOON_PARSE_FILES) {
      expect(readUi(file), `${file} больше не разбирает дату по полдню`).toContain('T12:00:00');
    }
  });

  it('публичный API отчётов не тронут', () => {
    const source = readUi('utils/reportUtils.ts');
    expect(source).toContain('export function toInputDate(value: unknown)');
    expect(source).toContain("export function fromInputDate(value: string, mode: 'start' | 'end')");
  });
});
