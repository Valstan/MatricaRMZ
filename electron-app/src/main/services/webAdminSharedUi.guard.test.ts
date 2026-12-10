// Гейт «веб-админ — оболочка над общим клиентом» (этапы 0 и 6 плана
// `docs/plans/web-admin-parity-2026-12.md`).
//
// Замысел нитки: web-admin становится ТРЕТЬЕЙ оболочкой над общим рендерером
// (`electron-app/src/renderer`) — как планшет (`android-app/vite.config.ts:13`).
// Значит, в веб-админе не должно быть СВОЕГО интерфейса и СВОИХ правил прав:
// всё, что там есть сегодня, — копии, которые миграция постепенно съедает.
//
// ЭТАП 6 (09.12.2026) — ПЕРЕКЛЮЧЕНИЕ СДЕЛАНО: веб-админ больше не рисует
// ничего сам. Списки «известных» выше пустые, а список `REMOVED_WEB_ADMIN_FILES`
// запрещает копиям вернуться. Правило осталось тем же, что и у планшета
// (`android-app/src/core/noUiCopy.guard.test.ts`), — здесь оно проверяется для
// веба, а не пересказывается: две формулировки одного правила разъедутся, и веб
// снова станет «второй версией интерфейса».
//
// Четыре проверки:
//   1. **Новых файлов интерфейса в web-admin — нет.** Список известных
//      исчерпывающий: новый `.tsx` в `web-admin/src` роняет гейт (значит —
//      новый экран мимо общего рендерера).
//   2. **Своей вёрстки — нет.** Планшет запрещает CSS совсем; у веба теперь
//      тоже нет (оформление приходит из общего рендерера).
//   3. **Второго HTTP-слоя не растёт.** `web-admin/src/api/*` удалён: транспортом
//      веба стал мост над общим рендерером.
//   4. **Коды прав — в одном месте и не растут.** Строковый код права в веб-админе
//      недопустим: карта прав одна (`shared/src/domain/permissions.ts`).
//   5. **Гейт проверяется на заведомой копии** — иначе он может молча ничего не
//      ловить (детектор без кодов пропускает всё).
//
// Проверка 1 снята сама, когда миграция удалит свои страницы: список известных
// — это потолок, а не обязанность.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { PermissionCode } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

const REPO = resolve(__dirname, '../../../..');
const WEB_SRC = resolve(REPO, 'web-admin/src');

type SrcFile = { path: string; text: string };

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    // Стили тоже в обходе: проверка «своей вёрстки» без них молчала бы (детектор,
    // который ничего не находит, выглядит как «всё в порядке»).
    else if (/\.(ts|tsx|css|scss|less)$/.test(full)) out.push(full);
  }
  return out;
}

function readWebSrc(): SrcFile[] {
  return walk(WEB_SRC).map((full) => ({
    path: relative(WEB_SRC, full).replace(/\\/g, '/'),
    text: readFileSync(full, 'utf8'),
  }));
}
/**
 * Файлы интерфейса веб-админа, которые есть СЕЙЧАС. Список ИСЧЕРПЫВАЮЩИЙ, и
 * после переключения (этап 6) он пустеет: веб-админ больше не рисует ничего
 * сам — он оболочка над общим рендерером.
 *
 * `web/main.tsx` — вход веб-оболочки: он ставит мост и грузит общий рендерер,
 * но НЕ содержит интерфейса (ни одного экрана, ни одной вёрстки).
 */
const KNOWN_UI_FILES = new Set(['web/main.tsx']);

/**
 * Своя вёрстка веб-админа. Планшетный гейт запрещает CSS совсем; здесь CSS
 * тоже больше нет — оформление приходит из общего рендерера.
 */
const KNOWN_STYLE_FILES = new Set<string>();

/**
 * Второй HTTP-слой веб-админа (`web-admin/src/api/*`) — нынешний «чужой»
 * транспорт. Миграция заменила его мостом: своего HTTP-слоя больше нет.
 */
const KNOWN_API_MODULES = new Set<string>();

/**
 * Где в веб-админе живут строковые коды прав и сколько их. Потолок, не цель:
 * миграция переносит капсы в `shared/src/domain/` и код уезжает отсюда.
 */
const KNOWN_PERMISSION_LITERALS: Record<string, number> = {};

/**
 * Файлы, которые переключение (этап 6) УДАЛИТ: свои страницы, свои
 * компоненты и api-слой веб-админа.
 *
 * Зачем список в гейте: «списка известных» самого по себе мало — он разрешает
 * копии жить. Этот список ЗАПРЕЩАЕТ им вернуться: если кто-то восстановит
 * страницу веб-админа или его api-слой, гейт покраснеет и назовёт файл.
 */
const REMOVED_WEB_ADMIN_FILES = [
  'src/main.tsx',
  'src/shared-types.ts',
  'src/styles.css',
  'src/auth/permissions.ts',
  'src/ui/AdminPage.tsx',
  'src/ui/AdminUsersPage.tsx',
  'src/ui/App.tsx',
  'src/ui/AuditPage.tsx',
  'src/ui/ChatPanel.tsx',
  'src/ui/ClientAdminPage.tsx',
  'src/ui/ContractDetailsPage.tsx',
  'src/ui/ContractsPage.tsx',
  'src/ui/DiagnosticsPage.tsx',
  'src/ui/EngineDetailsPage.tsx',
  'src/ui/EnginesPage.tsx',
  'src/ui/NotesPage.tsx',
  'src/ui/StatisticsPage.tsx',
  'src/ui/UserSettingsPage.tsx',
  'src/ui/components/AttachmentsPanel.tsx',
  'src/ui/components/Button.tsx',
  'src/ui/components/ErrorBoundary.tsx',
  'src/ui/components/GlobalInputAssist.tsx',
  'src/ui/components/Input.tsx',
  'src/ui/components/RepairChecklistPanel.tsx',
  'src/ui/components/SearchSelect.tsx',
  'src/ui/components/Tabs.tsx',
  'src/ui/hooks/useAutoGrowInputs.ts',
  'src/ui/utils/dateUtils.ts',
  'src/ui/utils/linkNavigation.ts',
  'src/ui/utils/search.ts',
];

function permissionCodes(): Set<string> {
  return new Set<string>(Object.values(PermissionCode));
}

/** Сколько строковых кодов прав в тексте. */
function countPermissionLiterals(text: string, codes: Set<string>): number {
  let n = 0;
  for (const m of text.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"/g)) {
    const value = m[1] ?? m[2];
    if (value && codes.has(value)) n += 1;
  }
  return n;
}

/** Новые файлы интерфейса сверх известных. */
function findNewUiFiles(files: SrcFile[]): string[] {
  return files
    .filter((f) => f.path.endsWith('.tsx'))
    .map((f) => f.path)
    .filter((p) => !KNOWN_UI_FILES.has(p))
    .sort();
}

/** Новая вёрстка сверх известной. */
function findNewStyleFiles(files: SrcFile[]): string[] {
  return files
    .filter((f) => /\.(css|scss|less)$/.test(f.path))
    .map((f) => f.path)
    .filter((p) => !KNOWN_STYLE_FILES.has(p))
    .sort();
}

/** Новые модули второго HTTP-слоя. */
function findNewApiModules(files: SrcFile[]): string[] {
  return files
    .filter((f) => f.path.startsWith('api/') && f.path.endsWith('.ts'))
    .map((f) => f.path)
    .filter((p) => !KNOWN_API_MODULES.has(p))
    .sort();
}

/** Коды прав: где появились новые файлы и где число выросло сверх потолка. */
function findPermissionDrift(
  files: SrcFile[],
  codes: Set<string>,
): { stray: string[]; grew: string[] } {
  const counts = new Map<string, number>();
  for (const f of files) {
    const n = countPermissionLiterals(f.text, codes);
    if (n > 0) counts.set(f.path, n);
  }
  const stray = [...counts.keys()]
    .filter((p) => !(p in KNOWN_PERMISSION_LITERALS))
    .sort();
  const grew: string[] = [];
  for (const [path, n] of counts) {
    const cap = KNOWN_PERMISSION_LITERALS[path];
    if (cap !== undefined && n > cap) grew.push(`${path}: было ${cap} → стало ${n}`);
  }
  return { stray, grew };
}

describe('веб-админ — оболочка над общим клиентом', () => {
  const files = readWebSrc();
  const codes = permissionCodes();

  it('детектор кодов прав не пустой (иначе проверка 2 не значит ничего)', () => {
    expect(
      codes.size,
      'PermissionCode в shared пуст — детектор строковых кодов прав молчал бы',
    ).toBeGreaterThan(0);
  });

  it('в веб-админе нет НОВЫХ файлов интерфейса сверх известных', () => {
    expect(
      findNewUiFiles(files),
      'в web-admin появился свой файл интерфейса — интерфейс программы должен быть общим (electron-app/src/renderer); список известных: docs/plans/web-admin-parity-2026-12.md',
    ).toEqual([]);
  });

  it('в веб-админе нет НОВОЙ вёрстки (правило — как у планшета)', () => {
    expect(
      findNewStyleFiles(files),
      'в web-admin появился свой CSS — оформление должно быть общим (electron-app/src/renderer); правило живёт в android-app/src/core/noUiCopy.guard.test.ts',
    ).toEqual([]);
  });

  it('второй HTTP-слой (web-admin/src/api) не растёт', () => {
    expect(
      findNewApiModules(files),
      'в web-admin появился новый api-модуль — транспортом веба станет мост над общим рендерером, а не второй слой REST',
    ).toEqual([]);
  });

  it('коды прав в веб-админе живут только в известных файлах и не растут', () => {
    const { stray, grew } = findPermissionDrift(files, codes);
    expect(
      stray,
      'коды прав в web-admin продублированы в новом файле — карта прав одна (shared/src/domain/permissions.ts)',
    ).toEqual([]);
    expect(
      grew,
      'число строковых кодов прав в web-admin выросло — карта прав разошлась с общей',
    ).toEqual([]);
  });

  it('свои страницы, компоненты и api-слой веб-админа удалены и не вернулись', () => {
    // Этап 6: веб-админ переключён на общий рендерер, его копии удалены.
    // Список «известных» выше только разрешает жить — этот список ЗАПРЕЩАЕТ
    // вернуться: восстановленный экран или api-слой = вторая программа.
    const back = REMOVED_WEB_ADMIN_FILES.filter((rel) => existsSync(resolve(WEB_SRC, rel))).sort();
    expect(
      back,
      'в веб-админе снова появился свой интерфейс или api-слой — интерфейс программы должен быть общим (electron-app/src/renderer)',
    ).toEqual([]);
  });

  it('гейт ловит заведомую копию: новый файл интерфейса', () => {
    const synthetic: SrcFile[] = [...files, { path: 'ui/components/NewWidget.tsx', text: 'export const X = 1;' }];
    expect(findNewUiFiles(synthetic)).toEqual(['ui/components/NewWidget.tsx']);
  });

  it('гейт ловит заведомую копию: своя вёрстка', () => {
    const synthetic: SrcFile[] = [...files, { path: 'ui/theme.css', text: 'body{}' }];
    expect(findNewStyleFiles(synthetic)).toEqual(['ui/theme.css']);
  });

  it('гейт ловит заведомую копию: новый api-модуль', () => {
    const synthetic: SrcFile[] = [...files, { path: 'api/warehouse.ts', text: 'export const x = 1;' }];
    expect(findNewApiModules(synthetic)).toEqual(['api/warehouse.ts']);
  });

  it('гейт ловит заведомую копию: код права в новом файле', () => {
    const sample = [...codes][0];
    const synthetic: SrcFile[] = [...files, { path: 'ui/SomePage.tsx', text: `const x = '${sample}';` }];
    const { stray } = findPermissionDrift(synthetic, codes);
    expect(stray).toEqual(['ui/SomePage.tsx']);
  });

  it('известных файлов с кодами прав не осталось — карта прав одна, в веб-админе её нет', () => {
    // После переключения (этап 6) у веб-админа нет НИ своей карты капс, ни своих
    // страниц: любой строковый код права в нём — уже дрейф, а не «рост с потолка».
    expect(Object.keys(KNOWN_PERMISSION_LITERALS)).toEqual([]);
  });

  it('гейт ловит заведомую копию: код права в ЛЮБОМ файле веб-админа', () => {
    // Потолка нет ⇒ «рост» невозможен, зато любой файл с кодом — уже чужой.
    const sample = [...codes][0];
    const synthetic: SrcFile[] = [...files, { path: 'web/main.tsx', text: `const x = '${sample}';` }];
    const { stray, grew } = findPermissionDrift(synthetic, codes);
    expect(stray).toEqual(['web/main.tsx']);
    expect(grew).toEqual([]);
  });
});
