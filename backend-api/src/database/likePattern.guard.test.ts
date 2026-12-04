import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож: правила экранирования LIKE живут в ОДНОМ месте.
 *
 * Что было: правила экранирования `%`, `_` и `\` жили в двух местах. Складской
 * поиск по номенклатуре их применял, а фильтры конструктора отчётов — нет: «50%»
 * находил всё, что содержит «50», а «AB_C» — «ABC». Теперь правило одно
 * (`database/likePattern`), а этот сторож не даёт появиться второй копии и не
 * даёт одному из двух мест поиска перестать его брать.
 *
 * Третье правило — про `ESCAPE`: без него экранирование бессмысленно (экранированный
 * `%` без `ESCAPE` — это «%» с неизвестным символом за ним, и Postgres такой запрос
 * отвергнет). Проверяется текст SQL внутри шаблонов; вызовы drizzle (`like(col,
 * pattern)`) — строчные, и в них драйвер сам экранирует метасимволы (SQLite
 * `ESCAPE` не понимает).
 */

const here = fileURLToPath(import.meta.url);
const backendSrc = join(here, '..', '..');

/**
 * Места, где LIKE строит шаблон из значения, маски в которых НЕВОЗМОЖНЫ:
 * значение — uuid/цифры/константа, а не свободный ввод оператора.
 * Проверено чтением кода; при правке — перечитать и обновить причину.
 */
const LIKE_WITHOUT_ESCAPE_IS_SAFE: Record<string, string> = {
  'services/sync/syncPrivacy.ts': 'в LIKE идёт id пользователя (uuid) — метасимволов в нём нет',
  'scripts/checkEmployeeMergeRepoint.ts': 'в LIKE идёт id записи (uuid) — метасимволов в нём нет',
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      walk(full, out);
      continue;
    }
    if (!entry.endsWith('.ts')) continue;
    if (entry.endsWith('.test.ts')) continue;
    out.push(full);
  }
  return out;
}

describe('SQL LIKE: правила экранирования в одном месте', () => {
  it('экранировать метасимволы LIKE может только общий модуль', () => {
    const offenders: string[] = [];
    for (const file of walk(backendSrc)) {
      const rel = relative(backendSrc, file).replace(/\\/g, '/');
      if (rel === 'database/likePattern.ts') continue;
      const text = readFileSync(file, 'utf8');
      text.split('\n').forEach((line, index) => {
        // `%` → `\%` и `_` → `\_`: экранирование метасимволов LIKE.
        if (!/\.replace\(\/[%_]\/g/.test(line)) return;
        offenders.push(`${rel}:${index + 1} — ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('оба места поиска берут правила экранирования из общего модуля', () => {
    for (const rel of ['routes/reports.ts', 'services/warehouseService.ts']) {
      const text = readFileSync(join(backendSrc, ...rel.split('/')), 'utf8');
      expect(text, `${rel} должен брать шаблоны LIKE из database/likePattern`).toContain(
        "from '../database/likePattern.js'",
      );
    }
  });

  it('шаблон LIKE со значением из ввода всегда идёт с ESCAPE', () => {
    const offenders: string[] = [];
    for (const file of walk(backendSrc)) {
      const rel = relative(backendSrc, file).replace(/\\/g, '/');
      if (rel in LIKE_WITHOUT_ESCAPE_IS_SAFE) continue;
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      lines.forEach((line, index) => {
        // Заглавные — это текст SQL внутри шаблонов; строчные — вызовы drizzle.
        const match = /\b(LIKE|ILIKE)\b/.exec(line);
        if (!match) return;
        const after = line.slice(match.index + match[0].length).trim();
        // Шаблон-константа ('%...%') — маски в нём заданы заранее, ввода оператора нет.
        if (after.startsWith("'") || after.startsWith('"')) return;
        // Дальше — параметр: значение приходит извне.
        if (!after.includes('${') && !after.startsWith('$')) return;
        // `ESCAPE` должен принадлежать ЭТОМУ LIKE: ищем до следующего LIKE/ILIKE,
        // иначе соседняя ветка прикрыла бы свой экранированный шаблон.
        let window = line;
        for (let ahead = index + 1; ahead < lines.length && ahead <= index + 3; ahead += 1) {
          if (/\b(LIKE|ILIKE)\b/.test(lines[ahead] ?? '')) break;
          window += `\n${lines[ahead]}`;
        }
        if (window.includes('ESCAPE')) return;
        offenders.push(`${rel}:${index + 1} — ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
