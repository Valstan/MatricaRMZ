#!/usr/bin/env node
/**
 * Сторож порядка миграций: миграция, добавленная в `main` ПОЗЖЕ уже выпущенной,
 * не должна иметь отметку времени (`when`) старше неё.
 *
 * ── Что это ловит и почему ────────────────────────────────────────────────
 *
 * Мигратор drizzle **не сверяет содержимое**, а идёт по полю `when` в
 * `backend-api/drizzle/meta/_journal.json`: применяются записи, у которых
 * `when` **больше** отметки последней применённой миграции
 * (`drizzle.__drizzle_migrations.created_at` — берётся одна строка, максимальная
 * по `created_at`).
 *
 * Отсюда дыра: если в `main` слить миграцию, чья отметка времени оказалась
 * **раньше** отметки уже применённой на сервере, мигратор её пропустит — и
 * больше никогда не применит (как только появится запись с более новой
 * отметкой, правило «только новее последней» снова её пропустит). `db:migrate`
 * при этом отрабатывает с кодом 0 и печатает «migrations applied».
 *
 * Факт из инцидента 03.12.2026 (промт КАРМАНА #1090, релиз v3.157.0):
 * миграция `0143_production_program_nomenclature` была слита в `main` ПОЗЖЕ
 * `0144_contract_stock_movements`, но несла отметку времени на час раньше.
 * Мигратор её пропустил ⇒ на проде не появились колонки `nomenclature_id` /
 * `nomenclature_name` ⇒ 136 событий «backend unhandled rejection» за 8 часов
 * (падало чтение строк производственной программы и складских движений),
 * а `db:migrate` рапортовал «applied».
 *
 * ── Правила ──────────────────────────────────────────────────────────────
 *
 *   1. ГИГИЕНА ЖУРНАЛА: каждый `.sql` имеет запись в журнале, и наоборот.
 *      Миграция вне журнала применяется «молча» (не вовсе).
 *   2. ПОРЯДОК В ЖУРНАЛЕ: журнал отсортирован по `when` (idx ↑ ⇒ when ↑) —
 *      так его строит собственный скрипт репо `scripts/rebuild-drizzle-journal.mjs`.
 *   3. ПОРЯДОК СЛИЯНИЯ: миграция, слитая в базовую ветку позже другой, обязана
 *      иметь `when` новее её. Именно это правило ловит класс инцидента:
 *      «миграция из долгоживущей ветки приехала в `main` после релиза, но с
 *      отметкой времени файла, а не места в очереди».
 *   4. ЯКОРЬ БАЗЫ: миграция, добавленная в ветку, обязана иметь `when` новее
 *      максимального `when` среди миграций базовой ветки — иначе сервер, уже
 *      применивший базовую ветку, её пропустит.
 *   5. АУДИТ СЕРВЕРА (по выгрузке `drizzle.__drizzle_migrations`): миграция,
 *      которой на сервере НЕТ, но `when` не новее последней применённой, не
 *      применится штатным мигратором — сервер её пропустит и в следующий раз.
 *      (Мигратор проекта из промта #1095 такую миграцию применяет — но до его
 *      выкатки на сервере её нет, и сверка схемы после накатки (`migrationSchema.ts`)
 *      — единственный способ узнать об этом.)
 *
 * Правила 1–2 дублируют сторож `backend-api/src/tests/drizzleJournal.guard.test.ts`
 * (промт КАРМАНА #1095) — здесь они нужны, чтобы инструмент был самодостаточным:
 * он же работает по выгрузке сервера, а не по репозиторию.
 *
 * ── Запуск ───────────────────────────────────────────────────────────────
 *
 *   node scripts/ci/check-migration-order.mjs                  # всё, что можно
 *   node scripts/ci/check-migration-order.mjs --base origin/main
 *   node scripts/ci/check-migration-order.mjs --drizzle-dir <каталог>
 *   node scripts/ci/check-migration-order.mjs --applied <tsv>    # аудит сервера
 *
 * Формат `--applied`: выгрузка `drizzle.__drizzle_migrations` — по строке на
 * запись `id<TAB>hash<TAB>created_at` (тот же формат, что читает
 * `scripts/rebuild-drizzle-journal.mjs`).
 *
 * Правила 1–2 читают только журнал (работают везде). Правила 3–5 читают git
 * или выгрузку: без них они пропускаются с явной пометкой SKIPPED, а не молча.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const idx = args.indexOf(name);
  if (idx === -1 || !args[idx + 1]) return fallback;
  return args[idx + 1];
}
const drizzleDir = path.resolve(argValue('--drizzle-dir', path.join(repoRoot, 'backend-api', 'drizzle')));
const baseRef = argValue('--base', 'origin/main');
const requireBase = args.includes('--require-base');

const journalPath = path.join(drizzleDir, 'meta', '_journal.json');

/** Одна запись журнала. */
function readJournal() {
  if (!fs.existsSync(journalPath)) {
    console.error(`Журнал миграций не найден: ${journalPath}`);
    process.exit(2);
  }
  const raw = fs.readFileSync(journalPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.entries)) {
    console.error(`Журнал миграций не разобран: ${journalPath}`);
    process.exit(2);
  }
  return parsed.entries.map((entry, position) => ({
    idx: Number(entry.idx ?? position),
    when: Number(entry.when),
    tag: String(entry.tag),
  }));
}

/** Теги файлов миграций, лежащих в каталоге (без `meta/`). */
function readSqlTags() {
  return fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.replace(/\.sql$/, ''));
}

function git(...cmd) {
  try {
    return execFileSync('git', cmd, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch {
    return null;
  }
}

/** Отметка времени (`when`) журнала в указанной ревизии — или null, если ревизии нет. */
function journalOfRef(ref) {
  const raw = git('show', `${ref}:backend-api/drizzle/meta/_journal.json`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.entries)) return null;
    return parsed.entries.map((entry, position) => ({
      idx: Number(entry.idx ?? position),
      when: Number(entry.when),
      tag: String(entry.tag),
    }));
  } catch {
    return null;
  }
}

/**
 * Порядок слияния миграций в базовую ветку: тег → отметка времени коммита,
 * который принёс файл (`git log --diff-filter=A`). Squash-merge: коммит один.
 *
 * Возвращается в ХРОНОЛОГИЧЕСКОМ порядке (старые сначала): `git log` печатает
 * наоборот (новые сначала), а сравнивать надо «миграция, слитая позже, обязана
 * иметь `when` новее». В одном коммите порядок файлов — по отметке времени.
 */
function mergeOrderOf(ref, entries) {
  const out = git('log', '--diff-filter=A', '--format=%ct', '--name-only', `${ref}`, '--', 'backend-api/drizzle');
  if (!out) return null;
  const order = [];
  let commitTs = 0;
  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\d{9,}$/.test(trimmed)) {
      commitTs = Number(trimmed);
      continue;
    }
    if (!trimmed.endsWith('.sql')) continue;
    // git печатает путь от корня репозитория («backend-api/drizzle/…») — берём имя файла.
    const tag = path.basename(trimmed).replace(/\.sql$/, '');
    if (!order.some((item) => item.tag === tag)) order.push({ tag, commitTs });
  }
  if (order.length === 0) return null;
  const whenByTag = new Map(entries.map((e) => [e.tag, e.when]));
  return order
    .map((item) => ({ ...item, when: whenByTag.get(item.tag) ?? 0 }))
    .sort((a, b) => a.commitTs - b.commitTs || a.when - b.when);
}

const problems = [];
const notes = [];

const journal = readJournal();
const sqlTags = readSqlTags();
const journalTags = new Set(journal.map((e) => e.tag));

// ── Правило 1: гигиена журнала ────────────────────────────────────────────
for (const tag of sqlTags) {
  if (!journalTags.has(tag)) {
    problems.push(
      `Р1: файл ${tag}.sql не числится в журнале — мигратор его не увидит (применяется «молча»).`,
    );
  }
}
for (const entry of journal) {
  if (!sqlTags.includes(entry.tag)) {
    problems.push(`Р1: в журнале есть запись ${entry.tag}, а файла ${entry.tag}.sql нет.`);
  }
}

// ── Правило 2: журнал отсортирован по времени ─────────────────────────────
const seenWhen = new Map();
for (const entry of journal) {
  const prev = seenWhen.get(entry.when);
  if (prev !== undefined) {
    problems.push(`Р2: отметка времени ${entry.when} повторяется (${prev} и ${entry.tag}).`);
  }
  seenWhen.set(entry.when, entry.tag);
}
for (let i = 1; i < journal.length; i += 1) {
  const prev = journal[i - 1];
  const cur = journal[i];
  if (cur.when <= prev.when) {
    problems.push(
      `Р2: журнал не отсортирован по времени — ${cur.tag} (${cur.when}) идёт после ${prev.tag} (${prev.when}).`,
    );
  }
}

// ── Правило 3: порядок слияния ────────────────────────────────────────────
const mergeOrder = mergeOrderOf(baseRef, journal);
if (!mergeOrder) {
  notes.push(`Р3: пропущен — нет истории git по ${baseRef} (мелкий клон).`);
} else {
  const seen = [];
  for (const { tag, when, commitTs } of mergeOrder) {
    if (!when) continue;
    for (const earlier of seen) {
      if (when <= earlier.when) {
        problems.push(
          `Р3: ${tag} слита позже ${earlier.tag}, но её отметка времени (${when}) не новее (${earlier.when}) — ` +
            `мигратор пропустит её на сервере, где ${earlier.tag} уже применена.`,
        );
      }
    }
    seen.push({ tag, when, commitTs });
  }
}

// ── Правило 4: якорь базовой ветки ────────────────────────────────────────
const baseJournal = journalOfRef(baseRef);
if (!baseJournal) {
  const message = `Р4: пропущен — ревизия ${baseRef} недоступна.`;
  if (requireBase) {
    problems.push(`${message} (--require-base: база обязательна)`);
  } else {
    notes.push(message);
  }
} else {
  const baseTags = new Set(baseJournal.map((e) => e.tag));
  const baseMaxWhen = baseJournal.reduce((max, e) => Math.max(max, e.when), 0);
  const added = journal.filter((e) => !baseTags.has(e.tag));
  for (const entry of added) {
    if (entry.when <= baseMaxWhen) {
      problems.push(
        `Р4: ${entry.tag} добавлена в ветку с отметкой времени ${entry.when} — не новее максимальной ` +
          `отметки базовой ветки (${baseMaxWhen}). Сервер, применивший базу, эту миграцию пропустит.`,
      );
    }
  }
  if (added.length === 0) notes.push(`Р4: новых миграций относительно ${baseRef} нет.`);
}

// ── Правило 5: аудит сервера по выгрузке применённых миграций ────────────
const appliedPath = argValue('--applied', null);
if (!appliedPath) {
  notes.push('Р5: пропущен — нет выгрузки применённых миграций (--applied <tsv>).');
} else {
  const appliedFile = path.resolve(appliedPath);
  if (!fs.existsSync(appliedFile)) {
    problems.push(`Р5: файл выгрузки не найден: ${appliedFile}`);
  } else {
    const rows = fs
      .readFileSync(appliedFile, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const [id, hash, createdAt] = line.split(/\t+/);
        return { id: Number(id), hash: String(hash ?? ''), createdAt: Number(createdAt) };
      })
      .filter((row) => Number.isFinite(row.createdAt));
    const maxApplied = rows.reduce((max, row) => Math.max(max, row.createdAt), 0);
    const appliedHashes = new Set(rows.map((row) => row.hash));
    for (const entry of journal) {
      const file = path.join(drizzleDir, `${entry.tag}.sql`);
      if (!fs.existsSync(file)) continue;
      const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const alreadyApplied = appliedHashes.has(hash);
      if (!alreadyApplied && entry.when <= maxApplied) {
        problems.push(
          `Р5: ${entry.tag} на сервере НЕ применена, но её отметка времени (${entry.when}) не новее ` +
            `последней применённой (${maxApplied}) — штатный мигратор пропустит её и сейчас, и в следующий раз.`,
        );
      }
    }
    console.log(`Выгрузка: ${rows.length} записей; последняя применённая — ${maxApplied}`);
  }
}

// ── Отчёт ─────────────────────────────────────────────────────────────────
console.log(`Журнал: ${journalPath}`);
console.log(`Миграций в журнале: ${journal.length}; файлов .sql: ${sqlTags.length}`);
for (const note of notes) console.log(`SKIPPED: ${note}`);

if (problems.length === 0) {
  console.log('Порядок миграций в порядке — замечаний нет.');
  process.exit(0);
}

console.error('');
console.error(`НАРУШЕНИЙ: ${problems.length}`);
for (const problem of problems) console.error(`  - ${problem}`);
console.error('');
console.error('Как чинить: отметка времени миграции — это её место в очереди.');
console.error('Ставить её строго позже всего, что уже есть в базовой ветке:');
console.error(
  '  node -e "const fs=require(\'fs\');const p=\'backend-api/drizzle/meta/_journal.json\';' +
    'const j=JSON.parse(fs.readFileSync(p,\'utf8\'));const last=j.entries[j.entries.length-1];' +
    'j.entries.push({idx:last.idx+1,version:\'7\',when:last.when+1000,tag:\'<тег>\',breakpoints:true});' +
    'fs.writeFileSync(p,JSON.stringify(j,null,2)+\'\\n\',\'utf8\');"',
);
process.exit(1);
