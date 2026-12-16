import { execFileSync } from 'node:child_process';
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Сторож карты функций (`docs/feature-map/modules.json`).
 *
 * Зачем он: карта без гейта протухает. Через месяц в ней будет раздел, которого
 * уже нет, и кнопка, которую переименовали, — и владелец, задавая вопрос по
 * карте, получит неверное имя. Гейт ловит это на merge, а не «когда-нибудь».
 *
 * Что держит этот сторож:
 *  1. **карта ↔ код** — на живом репозитории расхождений нет;
 *  2. **инструмент ПАДАЕТ на плохой фикстуре и называет каждое нарушение** —
 *     сторож, который молча проходит на плохом входе, хуже его отсутствия;
 *  3. **правки владельца — по форме** (`docs/feature-map/overrides.example.json`):
 *     они ссылаются только на узлы карты и только на переименовываемые.
 *
 * Проверка живёт ещё и отдельным шагом CI (`.github/workflows/test.yml`,
 * «Check feature map»): два независимых входа, чтобы не замаскировать друг
 * друга (правило репо: каждый гейт обязан иметь свой шаг в CI).
 */

const repoRoot = resolve(__dirname, '../../../..');
const scriptPath = join(repoRoot, 'scripts', 'feature-map', 'check-feature-map.mjs');
const mapPath = join(repoRoot, 'docs', 'feature-map', 'modules.json');
const overridesExamplePath = join(repoRoot, 'docs', 'feature-map', 'overrides.example.json');

type RunResult = { code: number; out: string };

function runScript(args: string[]): RunResult {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out: stdout };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

/**
 * Фикстура «живого» репозитория: копия тех файлов, из которых карта читается,
 * плюс испорченная карта. Копия, а не вырезка: инструмент должен видеть тот
 * же код, что и в репозитории, — иначе он проверяет не то.
 *
 * Копируется ровно то, что нужно проверке: реестр разделов, доменные файлы
 * (на них ссылаются узлы-сущности), страницы, штатные компоненты кнопок и
 * словари. Копия на машине с шифрованием EFS небыстрая, поэтому у теста
 * увеличенный таймаут.
 */
function makeBrokenFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'feature-map-'));
  const uiRoot = ['electron-app', 'src', 'renderer', 'src', 'ui'] as const;

  // Фильтр `cpSync` применяется и к самому корню копии — корневой каталог
  // пропускаем иначе, а с ним не копируется ничего.
  const domainFrom = join(repoRoot, 'shared', 'src', 'domain');
  cpSync(domainFrom, join(root, 'shared', 'src', 'domain'), {
    recursive: true,
    filter: (src) => src === domainFrom || (src.endsWith('.ts') && !src.includes('.test.')),
  });
  for (const dir of ['pages', 'components', 'ai']) {
    const from = join(repoRoot, ...uiRoot, dir);
    cpSync(from, join(root, ...uiRoot, dir), {
      recursive: true,
      filter: (src) => src === from || (src.endsWith('.tsx') && !src.includes('.test.')),
    });
  }
  for (const file of ['App.tsx', 'listKitRegistry.ts', join('shellV2', 'menuActions.ts'), join('services', 'uiSearchRegistry.ts')]) {
    const from = join(repoRoot, ...uiRoot, file);
    const to = join(root, ...uiRoot, file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }

  const map = JSON.parse(readFileSync(mapPath, 'utf8')) as Array<Record<string, unknown>>;

  const byId = (id: string) => map.find((n) => n.id === id);

  // 1. Раздел из карты убрали — код его знает, карта нет.
  const engines = byId('tab.engines');
  if (engines) {
    map.splice(map.indexOf(engines), 1);
  }

  // 2. Название раздела разошлось с реестром.
  const contracts = byId('tab.contracts');
  if (contracts) contracts.title = 'Договоры (как в коде)';

  // 3. Ссылка в никуда.
  const employees = byId('tab.employees');
  if (employees) employees.links = [...((employees.links as string[]) ?? []), 'tab.nesushchestvuyushchiy'];

  // 4. Пустое назначение.
  const workshops = byId('tab.workshops');
  if (workshops) workshops.summary = '   ';

  // 5. Кнопку страницы переименовали в коде — а в карте осталась старая надпись.
  const addEngine = byId('act.page.engines.add');
  if (addEngine) {
    const code = (addEngine.code ?? {}) as Record<string, unknown>;
    code.label = 'Добавить мотор';
  }

  mkdirSync(join(root, 'docs', 'feature-map'), { recursive: true });
  writeFileSync(join(root, 'docs', 'feature-map', 'modules.json'), JSON.stringify(map, null, 2), 'utf8');
  return root;
}

describe('карта функций: актуальность по коду', () => {
  it('на живом репозитории расхождений нет', () => {
    const result = runScript([]);
    expect(result.code, `расхождения карты с кодом:\n${result.out}`).toBe(0);
  });

  it('падает на заведомо плохой фикстуре и называет каждое нарушение', () => {
    const root = makeBrokenFixture();
    try {
      const result = runScript(['--root', root]);
      expect(result.code, 'инструмент прошёл на плохих данных — он бесполезен').toBe(1);
      expect(result.out, 'не назван пропавший раздел').toContain('section-missing');
      expect(result.out, 'не названо расхождение названия раздела').toContain('section-title-changed');
      expect(result.out, 'не названа битая ссылка').toContain('link-broken');
      expect(result.out, 'не названо пустое назначение').toContain('summary-missing');
      expect(result.out, 'не названо переименование кнопки').toContain('page-button-renamed');
      expect(result.out, 'не назван раздел «Двигатели»').toContain('Двигатели');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});

describe('карта функций: правки владельца', () => {
  it('пример правок ссылается только на узлы карты и только на переименовываемые', () => {
    expect(existsSync(overridesExamplePath), 'нет примера правок владельца').toBe(true);
    const raw = JSON.parse(readFileSync(overridesExamplePath, 'utf8')) as Record<string, string>;
    const map = JSON.parse(readFileSync(mapPath, 'utf8')) as Array<{ id: string; ownerRenameable?: boolean }>;
    const byId = new Map(map.map((n) => [n.id, n]));

    for (const [id, title] of Object.entries(raw)) {
      if (id.startsWith('_')) continue; // служебные пояснения
      const node = byId.get(id);
      expect(node, `правка ссылается на узел, которого нет в карте: ${id}`).toBeTruthy();
      expect(node?.ownerRenameable, `узел ${id} не переименовывается владельцем`).toBe(true);
      expect(String(title).trim().length, `правка ${id} — пустое название`).toBeGreaterThan(0);
    }
  });
});
