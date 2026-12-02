#!/usr/bin/env node
/* eslint-disable no-console */
// Составление текста «что нового» для welcome-окна релиза.
//
// Текст в окне пишет человек — но для автоматического релиза нужен черновик,
// иначе релиз не выйдет вовсе. Черновик собирается МАШИННО из заголовков
// слитых PR: заголовки в этом репозитории уже написаны по-человечески
// («номенклатура — создание позиции больше не зависает»), и задача скрипта —
// не выдумать, а причесать.
//
// Правила окна (AGENTS.md §Release process, п.2; гейт — releaseWelcome.test.ts):
//   - одна короткая фраза на новинку, **жирным только зачин**;
//   - символов `*` в видимом тексте нет;
//   - длина строки ≤ 160 знаков (RELEASE_WELCOME_HIGHLIGHT_MAX_CHARS);
//   - `intro` не заполняем, `outro` — одна строка-подсказка;
//   - эпиграф новый на каждый релиз (пул: scripts/release/epigraphs.json).
//
// Первый авто-релиз идёт с подтверждением человека: он читает этот черновик
// в релизном PR и правит, если нужно (политика: autoRelease.requireHumanConfirmation).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './release-policy.mjs';

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

const WELCOME_PATH = join(REPO_ROOT, 'shared', 'src', 'domain', 'releaseWelcome.ts');
const EPIGRAPHS_PATH = join(REPO_ROOT, 'scripts', 'release', 'epigraphs.json');

/** Предел длины строки новинки — как в shared/src/domain/releaseWelcome.ts. */
export const HIGHLIGHT_MAX_CHARS = 160;

const CONVENTIONAL_PREFIX = /^(feat|fix|chore|docs|refactor|perf|test|build|ci|style)(\([^)]*\))?\s*:\s*/i;
/** Хвост вида «(промт КАРМАНА #494)» — служебный, в окно не выносим. */
const PROMPT_TAIL = /\s*\([^)]*#\d+[^)]*\)\s*$/;

function capitalize(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return s.charAt(0).toLocaleUpperCase('ru-RU') + s.slice(1);
}

/** Убрать служебные хвосты и conventional-commit префикс. */
export function stripSubject(subject) {
  return String(subject ?? '')
    .replace(PROMPT_TAIL, '')
    .replace(CONVENTIONAL_PREFIX, '')
    .trim();
}

/** Разделить «модуль — что изменилось». */
export function splitModuleAndChange(text) {
  const parts = String(text ?? '').split(/\s+[—–-]\s+/);
  if (parts.length < 2) return { module: '', change: String(text ?? '').trim() };
  return { module: parts[0].trim(), change: parts.slice(1).join(' — ').trim() };
}

/** Обрезать строку под предел, не разрывая слово. */
export function clamp(text, max = HIGHLIGHT_MAX_CHARS) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Строка новинки из заголовка PR.
 *
 * Зачин помечается `**…**` — это разметка исходника, в окне её не видно
 * (гейт окна требует, чтобы в РАЗБРАННОЙ строке символов `*` не осталось,
 * то есть внутри зачина и остатка их быть не должно — вычищаем их из текста).
 * @returns {{line: string, module: string}|null}
 */
export function highlightFromSubject(subject) {
  const clean = stripSubject(subject).replace(/\*/g, '').trim();
  if (!clean) return null;
  const { module, change } = splitModuleAndChange(clean);
  const lead = capitalize(module || clean);
  const rest = module && change ? capitalize(change) : '';

  const prefix = `✦ **${lead}.**`;
  if (!rest) return { line: clamp(prefix), module };

  // Остаток ужимается под общий предел строки, слово не рвём.
  const budget = HIGHLIGHT_MAX_CHARS - prefix.length - 1;
  if (budget < 20) return { line: clamp(prefix), module };
  return { line: `${prefix} ${clamp(rest, budget)}`, module };
}

/** Первый свободный эпиграф (ещё не встречавшийся в истории релизов). */
export function pickEpigraph(historyText, pool = loadEpigraphPool()) {
  for (const quote of pool) {
    if (!historyText.includes(quote)) return quote;
  }
  return null;
}

/** Пул эпиграфов. */
export function loadEpigraphPool() {
  const raw = JSON.parse(readFileSync(EPIGRAPHS_PATH, 'utf8'));
  return raw.epigraphs ?? [];
}

/**
 * Собрать запись релиза.
 * @param {{version: string, date: string, subjects: string[], historyText: string}} input
 */
export function composeEntry({ version, date, subjects, historyText = '' }) {
  const lines = [];
  const modules = [];
  for (const subject of subjects) {
    const made = highlightFromSubject(subject);
    if (!made) continue;
    if (lines.includes(made.line)) continue;
    lines.push(made.line);
    if (made.module && !modules.includes(made.module)) modules.push(made.module);
    if (lines.length >= 12) break;
  }
  if (!lines.length) {
    throw new Error('Нет ни одной новинки: заголовки слитых PR не дали строки — релиз не идёт, текст пишет человек.');
  }
  const epigraph = pickEpigraph(historyText);
  if (!epigraph) {
    throw new Error('Пул эпиграфов исчерпан — новый цитаты нет, релиз не идёт (добавь строку в scripts/release/epigraphs.json).');
  }
  const titleModules = modules.slice(0, 3).map(capitalize).join(', ');
  const title = `Матрица3-РМЗ (${version.split('.')[1] ?? version}) — ${titleModules || 'накопленные исправления'}`;
  const outro = `Где искать: ${modules.slice(0, 3).map(capitalize).join(', ') || 'изменения'} — в привычных разделах программы.`;
  return {
    releaseLabel: version,
    releaseDate: date,
    epigraph,
    title,
    highlights: lines,
    outro,
  };
}

/** Отрисовать запись как TypeScript-литерал (как в releaseWelcome.ts). */
export function renderEntry(entry) {
  const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const highlights = entry.highlights.map((h) => `      ${q(h)},`).join('\n');
  return [
    '  {',
    `    releaseLabel: ${q(entry.releaseLabel)},`,
    `    releaseDate: ${q(entry.releaseDate)},`,
    `    epigraph: ${q(entry.epigraph)},`,
    `    title: ${q(entry.title)},`,
    '    highlights: [',
    highlights,
    '    ],',
    `    outro: ${q(entry.outro)},`,
    '  },',
  ].join('\n');
}

/** Вставить запись в начало RELEASE_WELCOME_HISTORY. */
export function insertEntry(source, entry) {
  const anchor = 'export const RELEASE_WELCOME_HISTORY: ReleaseWelcomeContent[] = [';
  const at = source.indexOf(anchor);
  if (at === -1) throw new Error('Не найден RELEASE_WELCOME_HISTORY в releaseWelcome.ts');
  const insertAt = at + anchor.length;
  return `${source.slice(0, insertAt)}\n${renderEntry(entry)}\n${source.slice(insertAt)}`;
}

/** Прочитать текст истории релизов (для проверки эпиграфа и заголовков). */
export function readHistoryText() {
  return readFileSync(WELCOME_PATH, 'utf8');
}

if (isMain) {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : (args[i + 1] ?? null);
  };
  const version = getArg('--version') ?? '0.0.0';
  const date = getArg('--date') ?? new Date().toISOString().slice(0, 10);
  const subjects = (getArg('--subjects') ?? '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    const entry = composeEntry({ version, date, subjects, historyText: readHistoryText() });
    console.log(renderEntry(entry));
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(1);
  }
}
