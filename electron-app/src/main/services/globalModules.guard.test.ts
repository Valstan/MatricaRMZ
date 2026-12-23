import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { OBJECT_CAPABILITIES } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

/**
 * Сторож реестра глобальных модулей (`docs/GLOBAL_MODULES.md`).
 *
 * Реестр без гейта протухает: через месяц он врёт, и агент пошёл строить модуль, который
 * уже есть. Здесь три связи проверяются машинно:
 *
 *  1. **реестр ↔ код** — каждый путь, названный в реестре, существует на диске;
 *  2. **реестр ↔ аудит** — каждая найденная копия общего модуля названа в реестре
 *     (иначе дубль снова станет «незаметным»);
 *  3. **«никакой своей копии»** — появление НОВОЙ копии общего модуля (escapeHtml,
 *     «где двигатель сейчас») ломает гейт; сам гейт проверяется на заведомой копии.
 *
 * Смысл гейта — не «всё объединить сейчас» (печать и «где двигатель сейчас» — хрупкие
 * зоны, их объединение отдельной ниткой), а «новых копий не плодить, старые — видеть».
 */

const REPO = resolve(__dirname, '../../../..');
const REGISTRY_PATH = resolve(REPO, 'docs/GLOBAL_MODULES.md');

/**
 * Бюджет реестра: он читается по необходимости, поэтому — короткий (план #125, п.1).
 *
 * Потолок байтов поднят с 24 КБ на 26 КБ (промт КАРМАНА #271): реестр к тому моменту
 * стоял на 24.6 КБ — на самой кромке, и строка нового глобального модуля (типографика
 * печати) в старый потолок не влезала. Настоящий предел реестра — строки (200): он
 * держится с запасом (110 строк), а байты упираются в кириллицу.
 *
 * Потолок поднят с 26 КБ на 28 КБ (промт КАРМАНА #287): строка нового глобального
 * модуля (контракт «материалы клиента») в старый потолок не влезала — реестр стоял
 * на 26.6 КБ при потолке 26 КБ. Тот же случай, что и #271: правило пополнения требует
 * внести новый модуль, а бюджет на него не рассчитан.
 *
 * Потолок поднят с 28 КБ на 30 КБ (промт КАРМАНА #1062, 03.12.2026): строка про
 * «план секции против сводки по договору» в карточке контракта — решение по
 * задвоению, которое владелец разобрал по планам модуля. Реестр стоял на 28.6 КБ при
 * потолке 28 КБ (запас — 22 байта), то есть правило пополнения снова было не выполнимо.
 * Третий случай подряд одного класса — значит, потолок надо поднимать по факту, а не
 * запрещать реестру пополняться.
 *
 * Потолок поднят с 30 КБ на 32 КБ (заказ владельца 04.12.2026, вкладки и файлы
 * производственной программы): в реестр встали ТРИ строки — единый модуль вложений
 * карточки (`AttachmentsModule.tsx`), который был глобальным всегда, но в реестре не
 * значился, и два новых модуля нитки (перечень файлов программы, базовые опции её
 * печати). Перед подъёмом новые строки сжаты; реестр стоял на 31.2 КБ при потолке
 * 30 КБ. Четвёртый случай подряд одного класса — правило пополнения требует внести
 * модуль, а бюджет на него не рассчитан. Настоящий предел реестра — строки (200):
 * строк 123, запас есть, а байты упираются в кириллицу.
 *
 * Потолок поднят с 32 КБ на 36 КБ (04.12.2026, каталог производственных программ —
 * вторая нитка того же дня): в §«Дубли» встали ещё три строки (группировка узлов
 * каталога, сводка выполнения, копия форматтера даты) — реестр встал на 33.3 КБ при
 * потолке 32 КБ. Пятый случай подряд одного класса, и ровно та же причина: правило
 * пополнения требует внести строку, а бюджет на неё не рассчитан. Строк при этом
 * 103 из 200 — запас есть; байты упираются в кириллицу, поэтому потолок считаем
 * с запасом на две нитки, а не вплотную.
 *
 * Потолок поднят с 36 КБ на 40 КБ (10.12.2026, нитка «Поиск по файлам»): в §«Реестр»
 * встала строка про контракт передачи файла (привязка полосы загрузки к вкладке —
 * владелец 10.12.2026), а реестр уже стоял на 36.8 КБ при потолке 36 КБ — запас был
 * 48 байт, на строку не хватало. Шестой случай подряд одного класса: правило
 * пополнения требует внести строку, а бюджет на неё не рассчитан. Настоящий предел
 * реестра — строки (200): строк 104, запас есть; байты упираются в кириллицу, и
 * каждая нитка подряд упирается в этот потолок — считаем его с запасом на две нитки.
 */
const REGISTRY_LINE_LIMIT = 200;
// Поднят до 42 КБ (23.12.2026): строка реестра про реестр заездов двигателя
// (`shared/src/domain/engineVisitRecords.ts`, этап A) не влезла в остаток 40 КБ —
// тот же случай, что и предыдущие подъёмы; строк 135 из 200, запас по строкам есть.
const REGISTRY_BYTE_LIMIT = 42 * 1024;

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', 'out', '.verifier-electron']);

/**
 * Известные копии общих модулей — результат аудита (план #125, часть 3; находки #128).
 *
 * Список ИСЧЕРПЫВАЮЩИЙ: новая копия = красный гейт, пока её не разобрали и не записали
 * сюда и в реестр.
 */
const KNOWN_COPIES: Array<{ id: string; marker: RegExp; files: string[] }> = [
  {
    id: 'escapeHtml',
    marker: /(?:function|const)\s+escapeHtml\w*\s*[:=(]/,
    files: [
      'electron-app/src/renderer/src/ui/utils/printPreview.ts',
      'electron-app/src/renderer/src/ui/utils/productionProgramPrintHtml.ts',
      'electron-app/src/renderer/src/ui/utils/engineInventoryPrintHtml.ts',
      'electron-app/src/renderer/src/ui/utils/markdownLite.ts',
      'electron-app/src/renderer/src/ui/components/RepairChecklistPanel.tsx',
      'electron-app/src/renderer/src/ui/pages/SupplyRequestDetailsPage.tsx',
      'electron-app/src/main/services/fileService.ts',
      'electron-app/src/main/services/photoPrint.ts',
      'electron-app/src/main/services/toolsService.ts',
      // Копии веб-админа (`web-admin/src/ui/…`) из списка убраны: экран веб-админа
      // удалён при переключении на общий рендерер (этап 6 нити веб-паритета).
      // Держать их в «известных дублях» было бы враньём: файлов уже нет.
    ],
  },
];

/**
 * «Где двигатель сейчас» — шесть реализаций в домене и две копии в main.
 * Лестницы этапов разъезжаются: добавление этапа («Фаза», промт #116) требует правки
 * нескольких лестниц сразу. Объединение — отдельная нитка (риск регрессий на 2500+
 * двигателях), но молча разъехаться они не должны.
 */
const ENGINE_STAGE_LADDERS: Array<{ file: string; marker: string }> = [
  { file: 'shared/src/domain/repairStages.ts', marker: 'currentDatedStage' },
  { file: 'shared/src/domain/engineFactoryStage.ts', marker: 'engineFactoryStage' },
  { file: 'shared/src/domain/engineCurrentPass.ts', marker: 'currentPassStageEntries' },
  { file: 'shared/src/domain/actStages.ts', marker: 'actStageBest' },
  { file: 'shared/src/domain/productionProgram.ts', marker: 'productionProgramEngineStage' },
  { file: 'shared/src/domain/payments.ts', marker: 'isEngineDoneForCountdown' },
  { file: 'electron-app/src/main/services/engineService.ts', marker: 'actStageBest' },
  { file: 'electron-app/src/main/services/repairStageService.ts', marker: 'loadEngineStageMarks' },
];

function readRepo(rel: string): string {
  return readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
}

function listFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) listFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Ищет по всему исходному коду файлы, где объявлена своя копия общего модуля.
 *
 * Все маркеры — за один проход: каждый файл читается с диска ровно один раз.
 * Раньше на каждый маркер делался свой проход по всем четырём пакетам, а сам проход
 * стоял внутри теста — на монорепо-прогоне ожидание чтения дерева съедало бюджет
 * теста (промт КАРМАНА #278), и краснел гейт, а не дубль.
 */
function findCopyFiles(markers: RegExp[]): Map<RegExp, string[]> {
  const roots = [
    resolve(REPO, 'electron-app/src'),
    resolve(REPO, 'backend-api/src'),
    resolve(REPO, 'web-admin/src'),
    resolve(REPO, 'shared/src'),
  ];
  // Сам сторож — детектор, а не копия: его собственные примеры в тесте не считаются.
  const self = relative(REPO, __filename).replace(/\\/g, '/');
  const found = new Map<RegExp, string[]>(markers.map((marker) => [marker, [] as string[]]));
  for (const root of roots) {
    for (const file of listFiles(root)) {
      const rel = relative(REPO, file).replace(/\\/g, '/');
      if (rel === self) continue;
      const content = readFileSync(file, 'utf8');
      for (const marker of markers) {
        if (marker.test(content)) found.get(marker)?.push(rel);
      }
    }
  }
  for (const list of found.values()) list.sort();
  return found;
}

/** Пути, названные в реестре как файлы (строки таблиц вида `путь/файл.ts`). */
function registryPaths(text: string): string[] {
  const matches = text.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|tsx|md|sql|json))`/g);
  const paths = new Set<string>();
  for (const match of matches) {
    const value = match[1]!;
    if (!value.includes('/')) continue;
    paths.add(value);
  }
  return [...paths];
}

const registry = readFileSync(REGISTRY_PATH, 'utf8').replace(/\r\n/g, '\n');

/**
 * Копии собраны ОДИН раз — на этапе импорта файла, а не внутри теста.
 *
 * Поиск копий читает все исходники четырёх пакетов: это подготовка данных для
 * проверки, а не сама проверка. Внутри теста она попадала в его бюджет времени, и
 * на монорепо-прогоне (промт КАРМАНА #278) гейт краснел по таймауту на ровном
 * месте — общий ресурс машины делили четыре набора тестов разом.
 */
const COPY_FILES = findCopyFiles(KNOWN_COPIES.map((zone) => zone.marker));

describe('реестр глобальных модулей', () => {
  it('реестр живёт отдельным файлом и в бюджете', () => {
    expect(existsSync(REGISTRY_PATH), 'реестр глобальных модулей не найден').toBe(true);
    expect(registry.split('\n').length, 'реестр вырос за пределы оговоренного бюджета').toBeLessThanOrEqual(
      REGISTRY_LINE_LIMIT,
    );
    expect(
      Buffer.from(registry, 'utf8').length,
      'реестр вырос за пределы оговоренного бюджета',
    ).toBeLessThanOrEqual(REGISTRY_BYTE_LIMIT);
  });

  it('в реестре есть обязательные разделы', () => {
    for (const heading of ['## Реестр', '## Дубли', '## Каталог действий по объекту', '## Правило пополнения']) {
      expect(registry, `в реестре нет раздела «${heading}»`).toContain(heading);
    }
  });

  it('каждый путь, названный в реестре, существует на диске', () => {
    const missing = registryPaths(registry).filter((path) => !existsSync(resolve(REPO, path)));
    expect(missing, `в реестре названы несуществующие файлы: ${missing.join(', ')}`).toEqual([]);
  });

  it('реестр ссылается на карту приложения, а карта — на реестр', () => {
    expect(registry, 'реестр не связан с картой').toContain('CODEBASE_MAP.md');
    expect(readRepo('docs/CODEBASE_MAP.md'), 'в карте нет блока о глобальных модулях').toContain(
      'GLOBAL_MODULES.md',
    );
  });

  it('таблица типов объектов совпадает с доменом (реестр ↔ OBJECT_CAPABILITIES)', () => {
    // Реестр и домен — две записи одного факта. Разошлись — значит кнопка на карточке
    // рисуется по одной версии, а подсказка советует по другой.
    const rows = new Map<string, string[]>();
    for (const match of registry.matchAll(/^\|\s*`([a-z_]+)`\s*\|\s*([^|]+?)\s*\|$/gm)) {
      const capabilities = match[2]!.split('·').map((s) => s.trim()).filter(Boolean);
      rows.set(match[1]!, capabilities);
    }
    expect(rows.size, 'в реестре нет таблицы типов объектов').toBeGreaterThan(0);
    const domain = OBJECT_CAPABILITIES as Record<string, readonly string[]>;
    const mismatched: string[] = [];
    for (const [kind, capabilities] of rows) {
      const live = domain[kind];
      if (!live) {
        mismatched.push(`${kind}: в домене такого типа нет`);
        continue;
      }
      const liveSet = [...live].sort().join(',');
      const docSet = [...capabilities].sort().join(',');
      if (liveSet !== docSet) mismatched.push(`${kind}: реестр [${docSet}] ≠ домен [${liveSet}]`);
    }
    const missing = Object.keys(domain).filter((kind) => !rows.has(kind));
    expect(missing, `в реестре нет типов объектов: ${missing.join(', ')}`).toEqual([]);
    expect(mismatched, `реестр разошёлся с доменом: ${mismatched.join('; ')}`).toEqual([]);
  });
});

describe('«никакой своей копии» — новых копий общих модулей не плодим', () => {
  for (const zone of KNOWN_COPIES) {
    // Поиск копий прочитан выше — на этапе импорта файла, а не в теле теста:
    // скан всех исходников четырёх пакетов делит диск и процессор с остальными
    // наборами монорепо, и в теле теста он попадал в бюджет времени наравне
    // с самой проверкой. Проверка (что нашлось) осталась ровно той же.
    it(
      `${zone.id}: копии — ровно те, что разобраны в реестре`,
      () => {
        const found = COPY_FILES.get(zone.marker) ?? [];
        const known = [...zone.files].sort();
        const newCopies = found.filter((file) => !known.includes(file));
        expect(
          newCopies,
          `появилась своя копия «${zone.id}»: ${newCopies.join(', ')} — бери общий модуль или разбери дубль и впиши его в реестр`,
        ).toEqual([]);
        const vanished = known.filter((file) => !found.includes(file));
        expect(vanished, `копия «${zone.id}» пропала — обнови реестр: ${vanished.join(', ')}`).toEqual([]);
      },
      30_000,
    );
  }

  it('каждая известная копия названа в реестре (реестр ↔ аудит)', () => {
    const undocumented = KNOWN_COPIES.flatMap((zone) =>
      zone.files.filter((file) => !registry.includes(file)),
    );
    expect(undocumented, `копии не названы в реестре: ${undocumented.join(', ')}`).toEqual([]);
  });

  it('лестницы «где двигатель сейчас» — все на месте и все названы в реестре', () => {
    for (const ladder of ENGINE_STAGE_LADDERS) {
      expect(existsSync(resolve(REPO, ladder.file)), `файл исчез: ${ladder.file}`).toBe(true);
      expect(readRepo(ladder.file), `в ${ladder.file} нет «${ladder.marker}»`).toContain(ladder.marker);
      expect(registry, `в реестре не названа лестница ${ladder.file}`).toContain(ladder.file);
    }
  });
});

describe('самопроверка гейта (краснеет на заведомой копии)', () => {
  it('детектор ловит лишнюю копию, если её подсунуть', () => {
    const marker = KNOWN_COPIES[0]!.marker;
    // Заведомая копия в файле, которого нет в списке разобранных.
    const fake = 'function escapeHtmlFake(s: string) { return s; }';
    const detector = (content: string) => marker.test(content);
    expect(detector(fake), 'детектор не ловит заведомую копию').toBe(true);
    expect(detector('export function printRows(rows: string[]) { return rows; }')).toBe(false);
  });

  it('пустой реестр (обнулённый файл) ломает гейт, а не проходит молча', () => {
    const broken = '';
    expect(broken).not.toContain('## Реестр');
    expect(registry).toContain('## Реестр');
  });
});
