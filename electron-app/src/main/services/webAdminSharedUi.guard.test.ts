// Гейт «веб-админ — оболочка над общим клиентом» (этап 0 плана
// `docs/plans/web-admin-parity-2026-12.md`).
//
// Замысел нитки: web-admin становится ТРЕТЬЕЙ оболочкой над общим рендерером
// (`electron-app/src/renderer`) — как планшет (`android-app/vite.config.ts:13`).
// Значит, в веб-админе не должно быть СВОЕГО интерфейса и СВОИХ правил прав:
// всё, что там есть сегодня, — копии, которые миграция постепенно съедает.
//
// Гейт не «требует миграцию сейчас» — он запрещает расти копиям. Смысл тот же,
// что у `globalModules.guard.test.ts` («новых копий не плодить, старые — видеть»)
// и у `android-app/src/core/noUiCopy.guard.test.ts` (интерфейс общий).
//
// **Правило одно** — оно живёт в планшетном гейте (`android-app/src/core/noUiCopy.guard.test.ts`).
// Здесь оно проверяется для веба, а не пересказывается: две формулировки одного
// правила разъедутся, и веб снова станет «второй версией интерфейса».
//
// Четыре проверки:
//   1. **Новых файлов интерфейса в web-admin — нет.** Список известных исчерпывающий:
//      новый `.tsx` в `web-admin/src/ui` роняет гейт (значит — новый экран мимо
//      общего рендерера).
//   2. **Своей вёрстки — нет.** Планшет запрещает CSS совсем; у веба он уже есть
//      (`styles.css`), поэтому запрет такой же, но с baseline: новых CSS-файлов
//      не появляется.
//   3. **Второго HTTP-слоя не растёт.** `web-admin/src/api/*` — это нынешний
//      «чужой» транспорт веб-админа; у планшета своего api-слоя нет (у него мост).
//      Миграция заменяет его мостом — новых модулей api до этого быть не должно.
//   4. **Коды прав — в одном месте и не растут.** Строковый код права в веб-админе
//      допустим только в известных файлах и только в известном количестве: карта
//      прав одна (`shared/src/domain/permissions.ts`), вторая копия — дрейф.
//   5. **Гейт проверяется на заведомой копии** — иначе он может молча ничего не
//      ловить (детектор без кодов пропускает всё).
//
// Проверка 1 снимается сама, когда миграция удалит свои страницы: список известных
// — это потолок, а не обязанность.

import { readFileSync, readdirSync, statSync } from 'node:fs';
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
 * Файлы интерфейса веб-админа, которые есть СЕЙЧАС. Исчерпывающий список: миграция
 * удаляет эти страницы по мере перевода доменов на общий рендерер, и тогда запись
 * уходит из списка вместе с файлом. Появление нового — красный гейт.
 *
 * `web/main.tsx` — вход веб-оболочки (этап 1): интерфейса своего у неё нет, она
 * ставит мост и загружает общий рендерер. `main.tsx` — вход нынешней
 * админ-консоли (её интерфейс — в `ui/`, копия, которую миграция съедает).
 */
const KNOWN_UI_FILES = new Set([
  'main.tsx',
  'ui/AdminPage.tsx',
  'ui/AdminUsersPage.tsx',
  'ui/App.tsx',
  'ui/AuditPage.tsx',
  'ui/ChatPanel.tsx',
  'ui/ClientAdminPage.tsx',
  'ui/ContractDetailsPage.tsx',
  'ui/ContractsPage.tsx',
  'ui/DiagnosticsPage.tsx',
  'ui/EngineDetailsPage.tsx',
  'ui/EnginesPage.tsx',
  'ui/NotesPage.tsx',
  'ui/StatisticsPage.tsx',
  'ui/UserSettingsPage.tsx',
  'ui/components/AttachmentsPanel.tsx',
  'ui/components/Button.tsx',
  'ui/components/ErrorBoundary.tsx',
  'ui/components/GlobalInputAssist.tsx',
  'ui/components/Input.tsx',
  'ui/components/RepairChecklistPanel.tsx',
  'ui/components/SearchSelect.tsx',
  'ui/components/Tabs.tsx',
  'web/main.tsx',
]);

/**
 * Своя вёрстка веб-админа. Планшетный гейт запрещает CSS совсем; здесь CSS уже
 * есть, поэтому запрет такой же, но с потолком: новых файлов вёрстки не появляется.
 */
const KNOWN_STYLE_FILES = new Set(['styles.css']);

/**
 * Второй HTTP-слой веб-админа (`web-admin/src/api/*`) — нынешний «чужой» транспорт.
 * У планшета своего api-слоя нет: там мост. Миграция заменяет api-слои мостом,
 * поэтому новых модулей api до этого быть не должно.
 */
const KNOWN_API_MODULES = new Set([
  'api/adminUsers.ts',
  'api/audit.ts',
  'api/auth.ts',
  'api/chat.ts',
  'api/checklists.ts',
  'api/client.ts',
  'api/clients.ts',
  'api/diagnostics.ts',
  'api/ledger.ts',
  'api/masterdata.ts',
  'api/notes.ts',
  'api/parts.ts',
  'api/presence.ts',
  'api/updates.ts',
  'api/workshops.ts',
]);

/**
 * Где в веб-админе живут строковые коды прав и сколько их. Потолок, не цель:
 * миграция переносит капсы в `shared/src/domain/` и код уезжает отсюда.
 *
 * `auth/permissions.ts` — своя карта капс веб-админа (16 кодов): заменяется общей
 * картой `deriveUiCaps` на этапе 2. `ui/AdminUsersPage.tsx` — один зашитый код
 * права (`supply_requests.sign`) как значение по умолчанию для делегации.
 */
const KNOWN_PERMISSION_LITERALS: Record<string, number> = {
  'auth/permissions.ts': 16,
  'ui/AdminUsersPage.tsx': 1,
};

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

  it('гейт ловит заведомую копию: рост числа кодов прав в известном файле', () => {
    const sample = [...codes][0];
    const synthetic: SrcFile[] = files.map((f) =>
      f.path === 'auth/permissions.ts' ? { ...f, text: `${f.text}\nconst x = '${sample}';` } : f,
    );
    const { grew } = findPermissionDrift(synthetic, codes);
    expect(grew.length).toBe(1);
  });
});
