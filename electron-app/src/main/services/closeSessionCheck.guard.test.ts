import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Сторож пред-полёта закрытия сессии (`scripts/docs/close-session-check.mjs`).
 *
 * Зачем он: правила формы служебных файлов памяти живут в стороже
 * `docsMemoryLayout.guard.test.ts`, и агент узнаёт о них только тогда, когда
 * гейт УЖЕ покраснел. Факт из сессии 03.12.2026 (промт КАРМАНА #1086): строка
 * в `COMPLETED.md` длиннее 900 байт и заголовок файла пункта, не совпадающий с
 * текстом ссылки в индексе, всплыли ПОСЛЕ полного прогона тестов — цикл
 * «красный гейт → правка → полный прогон заново» стоил двух прогонов по
 * ~2.5 минуты. Пред-полёт ловит то же за секунды, ДО гейтов.
 *
 * Что держит этот сторож:
 *  1. инструмент проходит на живом репозитории (сейчас формы в порядке);
 *  2. инструмент ПАДАЕТ на заведомо плохой фикстуре и называет каждое
 *     нарушение — сторож, который молча проходит на плохом входе, хуже его
 *     отсутствия (принцип из `migrationOrder.guard.test.ts`);
 *  3. потолки инструмента совпадают с потолками сторожа форм памяти — иначе
 *     пред-полёт врал бы агенту (проверяется по исходнику сторожа);
 *  4. правило относительных ссылок работает: битая ссылка в файле пункта
 *     называется, а ссылка за пределы репозитория (соседний проект) — нет.
 */

const repoRoot = resolve(__dirname, '../../../..');
const scriptPath = join(repoRoot, 'scripts', 'docs', 'close-session-check.mjs');
const formsGuardPath = join(repoRoot, 'electron-app', 'src', 'main', 'services', 'docsMemoryLayout.guard.test.ts');
const registryGuardPath = join(repoRoot, 'electron-app', 'src', 'main', 'services', 'globalModules.guard.test.ts');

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
 * Прогоны инструмента по ЖИВОМУ репозиторию — на этапе импорта файла, а не внутри теста.
 *
 * Почему: инструмент обходит дерево документов в отдельном процессе node — это
 * подготовка данных к проверке, а не сама проверка, но внутри тела теста она
 * попадала в его бюджет времени: на монорепо-прогоне (`pnpm -r test`, четыре набора
 * разом) гейт краснел по таймауту в 5000 мс (M246), хотя в одиночку проходит за ~2 с.
 */
const LIVE_FORMS = runScript(['--forms']);
const LIVE_LIMITS = runScript(['--limits']);

/** Исходники сторожей форм памяти — читаются на этапе импорта файла. */
const FORMS_GUARD_SOURCE = readFileSync(formsGuardPath, 'utf8');
const REGISTRY_GUARD_SOURCE = readFileSync(registryGuardPath, 'utf8');

/** Фикстура с ЗАВЕДОМО плохими формами — по одному нарушению каждого вида. */
function makeBrokenFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'close-check-'));
  const docs = join(root, 'docs');
  mkdirSync(join(docs, 'pending'), { recursive: true });
  mkdirSync(join(docs, 'gotchas'), { recursive: true });

  writeFileSync(join(docs, 'SESSION_HANDOFF.md'), '# Session Handoff\n\n**Status:** IDLE\n', 'utf8');

  // 1. Строка done-индекса длиннее 900 байт.
  const longText = 'я'.repeat(1200);
  writeFileSync(
    join(docs, 'COMPLETED.md'),
    [
      '# Completed',
      '',
      `| 2026-12-03 | **Длинная строка** | \`#1\` | ${longText} |`,
      '| 2026-12-03 | **Короткая строка** | `#2` | ок |',
      '',
    ].join('\n'),
    'utf8',
  );

  // 2. Ссылка на пункт, которого нет; 3. заголовок файла не совпадает со ссылкой;
  // 4. файл пункта без строки в индексе.
  writeFileSync(
    join(docs, 'PENDING_FOLLOWUPS.md'),
    [
      '## 🟡 Техдолг',
      '- [🟡 Пункт без файла (промт #1)](pending/net-takogo-fajla.md)',
      '- [🟡 Пункт с чужим заголовком (промт #2)](pending/chuzhim-zagolovkom.md)',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    join(docs, 'pending', 'chuzhim-zagolovkom.md'),
    '# Совсем другой заголовок\n\nТекст пункта.\n',
    'utf8',
  );
  writeFileSync(
    join(docs, 'pending', 'siyornyy-punkt.md'),
    '# Сиротский пункт\n\nЕго нет в индексе.\n',
    'utf8',
  );

  // 5. Ссылка на запись грабли, которой нет.
  writeFileSync(
    join(docs, 'GOTCHAS.md'),
    '# Грабли\n\n| [M999](gotchas/M999.md) | симптом-якорь |\n',
    'utf8',
  );

  // 6. Реестр называет несуществующий файл.
  writeFileSync(
    join(docs, 'GLOBAL_MODULES.md'),
    '# Реестр\n\n| `scripts/docs/nesushchestvuyushchiy-fajl.ts` | модуль | 1 | — | — |\n',
    'utf8',
  );

  // 7. Относительная ссылка в файле пункта ведёт в никуда.
  writeFileSync(
    join(docs, 'pending', 'ssylka-v-nikuda.md'),
    '# Пункт с битой ссылкой\n\nСм. [нет такого файла](net-takogo-fajla.md).\n',
    'utf8',
  );

  // 8. Ссылка за пределы репозитория — соседний проект, не наша забота.
  writeFileSync(
    join(docs, 'pending', 'ssylka-naruzhu.md'),
    '# Пункт со ссылкой наружу\n\nСм. [соседний проект](../../../brain_matrica/adr/0013.md).\n',
    'utf8',
  );

  return root;
}

describe('пред-полёт закрытия сессии', () => {
  it('проходит на живом репозитории — формы сейчас в порядке', () => {
    const result = LIVE_FORMS;
    expect(result.code, `нарушения форм в рабочем дереве:\n${result.out}`).toBe(0);
  });

  it('падает на заведомо плохой фикстуре и называет каждое нарушение', () => {
    const root = makeBrokenFixture();
    const result = runScript(['--forms', '--root', root]);
    expect(result.code, 'инструмент прошёл на плохих данных — он бесполезен').toBe(1);
    expect(result.out, 'не названа длинная строка done-индекса').toContain('COMPLETED.md');
    expect(result.out, 'не назван потолок строки').toContain('900');
    expect(result.out, 'не названа ссылка без файла пункта').toContain('net-takogo-fajla');
    expect(result.out, 'не названо несовпадение заголовка пункта').toContain('chuzhim-zagolovkom');
    expect(result.out, 'не назван пункт, выпавший из индекса').toContain('siyornyy-punkt');
    expect(result.out, 'не названа ссылка на отсутствующую запись грабли').toContain('M999');
    expect(result.out, 'не названы несуществующие файлы реестра').toContain('nesushchestvuyushchiy-fajl');
    expect(result.out, 'не названа битая относительная ссылка').toContain('ssylka-v-nikuda');
    expect(result.out, 'не названа цель битой ссылки').toContain('net-takogo-fajla');
    expect(result.out, 'ссылка за пределы репозитория не битая').not.toContain('brain_matrica');
  });

  it('охват ссылок — файлы памяти; архивы в него не входят', () => {
    const scope = JSON.parse(runScript(['--scope']).out) as {
      files: string[];
      chunkDirs: string[];
      checked: number;
    };
    expect(scope.files).toEqual([
      'SESSION_HANDOFF.md',
      'COMPLETED.md',
      'PENDING_FOLLOWUPS.md',
      'GOTCHAS.md',
      'GLOBAL_MODULES.md',
    ]);
    expect(scope.chunkDirs).toEqual(['pending', 'gotchas']);
    const docsDir = join(repoRoot, 'docs');
    const chunkCount = (dir: string) =>
      readdirSync(join(docsDir, dir)).filter((f) => f.endsWith('.md')).length;
    expect(scope.checked).toBe(scope.files.length + chunkCount('pending') + chunkCount('gotchas'));
  });

  it('потолки инструмента совпадают с потолками сторожа форм памяти', () => {
    const limits = JSON.parse(LIVE_LIMITS.out) as Record<string, number>;
    const formsGuard = FORMS_GUARD_SOURCE;
    const registryGuard = REGISTRY_GUARD_SOURCE;

    /** Значение константы из исходника сторожа: `900` или `100 * 1024`. */
    const guardValue = (source: string, name: string): number => {
      const m = source.match(new RegExp(`const ${name} = (\\d+)(?: \\* 1024)?;`));
      if (!m) throw new Error(`в стороже нет константы ${name}`);
      const base = Number(m[1]);
      return m[0].includes('* 1024') ? base * 1024 : base;
    };

    expect(limits.HANDOFF_STICKER_LIMIT_BYTES).toBe(guardValue(formsGuard, 'HANDOFF_STICKER_LIMIT_BYTES'));
    expect(limits.HANDOFF_LIMIT_BYTES).toBe(guardValue(formsGuard, 'HANDOFF_LIMIT_BYTES'));
    expect(limits.COMPLETED_LIMIT_BYTES).toBe(guardValue(formsGuard, 'COMPLETED_LIMIT_BYTES'));
    expect(limits.COMPLETED_ROW_MAX_BYTES).toBe(guardValue(formsGuard, 'COMPLETED_ROW_MAX_BYTES'));
    expect(limits.PENDING_INDEX_LIMIT_BYTES).toBe(guardValue(formsGuard, 'PENDING_INDEX_LIMIT_BYTES'));
    expect(limits.PENDING_CHUNK_LIMIT_BYTES).toBe(guardValue(formsGuard, 'PENDING_CHUNK_LIMIT_BYTES'));
    expect(limits.GOTCHAS_INDEX_LIMIT_BYTES).toBe(guardValue(formsGuard, 'GOTCHAS_INDEX_LIMIT_BYTES'));
    expect(limits.REGISTRY_BYTE_LIMIT).toBe(guardValue(registryGuard, 'REGISTRY_BYTE_LIMIT'));
    expect(limits.REGISTRY_LINE_LIMIT).toBe(guardValue(registryGuard, 'REGISTRY_LINE_LIMIT'));
  });
});
