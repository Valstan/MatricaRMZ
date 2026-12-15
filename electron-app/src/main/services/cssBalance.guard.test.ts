// Сторож: в CSS программы не бывает незакрытых блоков.
//
// ЖИВОЙ ФАКТ (15.12.2026): в global.css потерялась закрывающая скобка у правила
// «шапку тянут» (PR #2431). Из-за этого 2694 строки правил после него попали
// внутрь незакрытого блока и перестали действовать: программа открывалась без
// интерфейса — вместо окна приветствия висел гигантский логотип. Сборка проходила
// (postcss к незакрытому блоку снисходителен), CI был зелёный — ловил только этот
// сторож.
//
// ПРАВИЛО: в каждом .css файле программы все блоки закрыты. Проверка снимает
// комментарии и строки, чтобы не считать фигурные скобки внутри них.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO = resolve(__dirname, '../../../..');
const RENDERER_UI = join(REPO, 'electron-app', 'src', 'renderer', 'src', 'ui');

/** Все .css файлы интерфейса. */
function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...cssFiles(full));
      continue;
    }
    if (name.endsWith('.css')) out.push(full);
  }
  return out;
}

/** Баланс блоков после снятия комментариев и строк. */
export function cssBlockBalance(css: string): number {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const withoutStrings = withoutComments.replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""');
  let depth = 0;
  let minDepth = 0;
  for (const ch of withoutStrings) {
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
    }
  }
  return depth === 0 && minDepth === 0 ? 0 : depth;
}

describe('CSS программы: все блоки закрыты', () => {
  it('ни один .css файл не оставляет блок незакрытым', () => {
    const broken = cssFiles(RENDERER_UI)
      .map((file) => ({ file, balance: cssBlockBalance(readFileSync(file, 'utf8')) }))
      .filter((row) => row.balance !== 0);
    expect(broken.map((row) => `${row.file} (баланс ${row.balance})`)).toEqual([]);
  });
});
