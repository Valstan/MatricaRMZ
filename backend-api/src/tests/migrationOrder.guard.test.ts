import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож порядка миграций (промт КАРМАНА #1090).
 *
 * Класс, который он закрывает: миграция, слитая в `main` ПОЗЖЕ уже выпущенной,
 * но с отметкой времени («when») старше неё ⇒ мигратор drizzle её пропускает
 * навсегда, а `db:migrate` рапортует «applied». Факт — инцидент 03.12.2026,
 * релиз v3.157.0: миграция `0143_production_program_nomenclature` (номенклатура
 * в строках производственной программы) не была применена на проде ⇒ 136
 * событий «backend unhandled rejection» за 8 часов.
 *
 * Сторож живёт в `scripts/ci/check-migration-order.mjs` и гоняется отдельным
 * шагом CI (`.github/workflows/migrations-check.yml`) — там есть полная
 * история git, нужная правилам Р3/Р4. Здесь проверяются правила, которые
 * читают только журнал (Р1/Р2), плюс сам инструмент на заведомо плохих
 * данных: сторож, который молча проходит на плохом входе, хуже его отсутствия.
 */

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scriptPath = join(repoRoot, 'scripts', 'ci', 'check-migration-order.mjs');
const drizzleDir = join(repoRoot, 'backend-api', 'drizzle');

type GuardResult = { code: number; out: string };

function runGuard(args: string[]): GuardResult {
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

/** Каталог-фикстура: копия миграций + свой журнал. */
function makeFixture(entries: Array<{ tag: string; when: number }>, files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'mig-guard-'));
  mkdirSync(join(dir, 'meta'), { recursive: true });
  for (const tag of files) {
    copyFileSync(join(drizzleDir, `${tag}.sql`), join(dir, `${tag}.sql`));
  }
  writeFileSync(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify(
      {
        version: '7',
        dialect: 'postgresql',
        entries: entries.map((entry, idx) => ({
          idx,
          version: '7',
          when: entry.when,
          tag: entry.tag,
          breakpoints: true,
        })),
      },
      null,
      2,
    ),
    'utf8',
  );
  return dir;
}

describe('сторож порядка миграций — журнал репо в порядке', () => {
  const journal = JSON.parse(readFileSync(join(drizzleDir, 'meta', '_journal.json'), 'utf8')) as {
    entries: Array<{ idx: number; when: number; tag: string }>;
  };
  const whenOf = (tag: string) => journal.entries.find((e) => e.tag === tag)?.when ?? 0;

  it('журнал отсортирован по времени и у каждой записи есть файл', () => {
    const files = new Set(
      readdirSync(drizzleDir)
        .filter((f) => f.endsWith('.sql'))
        .map((f) => f.replace(/\.sql$/, '')),
    );
    for (const entry of journal.entries) {
      expect(files.has(entry.tag), `нет файла ${entry.tag}.sql`).toBe(true);
    }
    for (let i = 1; i < journal.entries.length; i += 1) {
      const prev = journal.entries[i - 1]!;
      const cur = journal.entries[i]!;
      expect(
        cur.when,
        `журнал не отсортирован: ${cur.tag} идёт после ${prev.tag}`,
      ).toBeGreaterThan(prev.when);
    }
  });

  it('миграция 0143 несёт отметку времени новее 0144 (её слили позже)', () => {
    // Сорняк 03.12.2026: 0143 приехала в main 03.12 в 15:58, а 0144 — 03.12 в
    // 03:22, но отметка времени у 0143 была на час РАНЬШЕ ⇒ мигратор её
    // пропустил. Теперь отметка = момент слияния.
    expect(whenOf('0143_production_program_nomenclature')).toBeGreaterThan(
      whenOf('0144_contract_stock_movements'),
    );
  });

  it('инструмент проходит на журнале репо (правила без git)', () => {
    // База-фиктивная ревизия: правила Р3/Р4 пропускаются (истории нет), а
    // Р1/Р2 — настоящие, и они должны быть зелёными.
    const res = runGuard(['--drizzle-dir', drizzleDir, '--base', 'no-such-ref-for-guard-test']);
    expect(res.code, res.out).toBe(0);
  });
});

describe('сторож порядка миграций — ловит плохой вход', () => {
  it('миграция вне журнала (применяется молча) — нарушение', () => {
    const dir = makeFixture(
      [{ tag: '0144_contract_stock_movements', when: 1795534000000 }],
      ['0143_production_program_nomenclature', '0144_contract_stock_movements'],
    );
    const res = runGuard(['--drizzle-dir', dir, '--base', 'no-such-ref-for-guard-test']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('Р1');
  });

  it('журнал, не отсортированный по времени, — нарушение', () => {
    // 0144 в журнале стоит раньше 0143, а отметка времени у неё позже ⇒
    // порядок записей разошёлся с порядком времени.
    const dir = makeFixture(
      [
        { tag: '0144_contract_stock_movements', when: 1795534000000 },
        { tag: '0143_production_program_nomenclature', when: 1795530400000 },
      ],
      ['0143_production_program_nomenclature', '0144_contract_stock_movements'],
    );
    const res = runGuard(['--drizzle-dir', dir, '--base', 'no-such-ref-for-guard-test']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('Р2');
  });
});
