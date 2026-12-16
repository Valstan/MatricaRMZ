#!/usr/bin/env node
// Критические обновления: правило и машинный счёт по истории слияний.
//
// Правило — одно предложение в `scripts/release/release-policy.json`
// (`criticalUpdateRule.statement`); здесь оно ИСПОЛНЯЕТСЯ. Список руками не
// ведётся: счёт идёт по истории git.
//
// Откуда берётся «PR»: репозиторий мержит squash'ом, и в теме squash-коммита
// GitHub пишет номер слитого PR — «… (промт КАРМАНА #494) (#2258)». Номер
// берётся оттуда; соответствие «коммит → PR» — из самого git, а не из
// рукописного списка.
//
// Что считается критическим: PR, изменивший код продукта или миграции.
// PR, изменивший только документацию/тесты/CI/релизные скрипты, критическим
// не считается — оператора он не касается.
//
// Примеры:
//   node scripts/release/critical-updates.mjs                 # отчёт: счёт с прошлого релиза
//   node scripts/release/critical-updates.mjs --json          # то же машинно
//   node scripts/release/critical-updates.mjs --since v3.151.0
//   node scripts/release/critical-updates.mjs --last 20       # разбор последних 20 слитых PR
//   node scripts/release/critical-updates.mjs --daily 14      # накопление по дням (обоснование порога)

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadPolicy, ruleOf, REPO_ROOT } from './release-policy.mjs';

/** Этот файл запустили как скрипт (а не импортировали)? Windows-пути сравниваем через URL. */
const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

const GIT = 'git';

function git(args, { allowFail = false, cwd = REPO_ROOT } = {}) {
  try {
    return execFileSync(GIT, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return null;
    const detail = e.stderr ? String(e.stderr).trim() : String(e.message);
    throw new Error(`git ${args.join(' ')} не отработал: ${detail}`);
  }
}

/** Последний релизный тег `vX.Y.Z` (точка отсчёта накопленного). */
export function lastReleaseTag() {
  const out = git(['describe', '--tags', '--match', 'v*.*.*', '--abbrev=0'], { allowFail: true });
  return out ? out.trim() : null;
}

/**
 * Номер слитого PR из темы коммита:
 *  - squash-коммит: «… (#2258)» → 2258;
 *  - merge-коммит: «Merge pull request #2454 from Valstan/…» → 2454.
 *
 * Merge-мерж в репозитории разрешён (для длинных серий), и такие PR обязаны
 * попадать в счёт наравне с squash-ными — иначе фича, слитая merge-коммитом,
 * тихо не доезжает до порога авто-релиза.
 */
export function prNumberFromSubject(subject) {
  const text = String(subject ?? '');
  const merge = text.match(/^Merge pull request #(\d+)\b/);
  if (merge) return Number(merge[1]);
  const m = text.match(/\(#(\d+)\)\s*$/);
  return m ? Number(m[1]) : null;
}

/** Тема squash-коммита без номера PR и без технического хвоста. */
export function cleanSubject(subject) {
  const text = String(subject ?? '')
    .replace(/\s*\(#\d+\)\s*$/, '')
    .trim();
  const merge = text.match(/^Merge pull request #(\d+) from (.+)$/);
  if (merge) return `PR #${merge[1]} (${merge[2]})`;
  return text;
}

/**
 * Merge-коммит? У него два родителя — `git rev-list --parents` печатает их рядом.
 */
export function isMergeCommit(sha, cwd = REPO_ROOT) {
  const out = git(['rev-list', '--parents', '-n', '1', sha], { allowFail: true, cwd });
  if (!out) return false;
  return out.trim().split(/\s+/).length > 2;
}

/**
 * Файлы, изменённые коммитом:
 *  - для squash-коммита — весь диф слитого PR;
 *  - для merge-коммита — диф против ПЕРВОГО родителя, т.е. тоже диф PR.
 *
 * ⚠️ Без `-m` git не печатает diff для merge-коммита ⇒ такой PR выпадал из
 * счёта как «пустой диф» (16.12.2026: PR #2454 и #2436 не считались).
 */
export function changedFiles(sha, cwd = REPO_ROOT) {
  const args = ['show', '--name-only', '--format='];
  if (isMergeCommit(sha, cwd)) args.push('-m', '--first-parent');
  args.push(sha);
  const out = git(args, { allowFail: true, cwd });
  if (!out) return [];
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.includes('\u0000'));
}

function underRoot(file, root) {
  return file === root || file.startsWith(root);
}

function isTestFile(file, rule) {
  return rule.testFilePatterns.some((re) => re.test(file));
}

/**
 * Классификация PR по правилу.
 * @returns {{critical: boolean, evidence: string[], reason: string}}
 */
export function classifyFiles(files, rule) {
  const evidence = [];
  const inProduct = [];
  const inMigrations = [];
  const skipped = [];

  for (const file of files) {
    if (rule.excludedRoots.some((root) => underRoot(file, root))) {
      skipped.push(file);
      continue;
    }
    const isMigration = rule.migrationRoots.some((root) => underRoot(file, root));
    if (isMigration) {
      inMigrations.push(file);
      continue;
    }
    const isProduct = rule.productRoots.some((root) => underRoot(file, root));
    if (!isProduct) {
      skipped.push(file);
      continue;
    }
    if (isTestFile(file, rule)) {
      skipped.push(file);
      continue;
    }
    inProduct.push(file);
  }

  if (inProduct.length > 0) {
    evidence.push(...inProduct);
    return {
      critical: true,
      evidence: evidence.slice(0, 5),
      reason: `код продукта: ${inProduct.slice(0, 3).join(', ')}${inProduct.length > 3 ? ` и ещё ${inProduct.length - 3}` : ''}`,
    };
  }
  if (inMigrations.length > 0) {
    evidence.push(...inMigrations);
    return {
      critical: true,
      evidence: evidence.slice(0, 5),
      reason: `миграция схемы: ${inMigrations.slice(0, 3).join(', ')}`,
    };
  }
  const why = skipped.length === 0 ? 'пустой диф' : `только обвязка (${skipped.slice(0, 3).join(', ')})`;
  return { critical: false, evidence: [], reason: why };
}

/**
 * Список слитых PR на ветке `main` (по первому родителю) с их классификацией.
 * @param {{since?: string|null, sinceDays?: number|null, limit?: number|null, ref?: string}} opts
 *   `since` — тег-отсчёт; `undefined` — взять последний релизный тег,
 *   `null` — вся история; `sinceDays` — отрезок по дате («N days ago»).
 */
export function collectMergedPrs({ since = undefined, sinceDays = null, limit = null, ref = 'HEAD' } = {}) {
  const policy = loadPolicy();
  const rule = ruleOf(policy);

  // Отрезок по дате не соединяется с тегом-отсчётом: иначе «последние 14 дней»
  // обрезались бы последним релизом (тег свежий — остаётся один день).
  const base = sinceDays ? null : since === undefined ? lastReleaseTag() : since;
  const range = base ? `${base}..${ref}` : ref;
  const args = ['log', '--first-parent', '--format=%H%x1f%s%x1e'];
  if (sinceDays) args.push(`--since=${sinceDays} days ago`);
  if (limit) args.push(`-${limit}`);
  args.push(range);

  const raw = git(args);
  const entries = [];
  for (const chunk of raw.split('\u001e')) {
    const trimmed = chunk.replace(/^\s+/, '');
    if (!trimmed) continue;
    const sep = trimmed.indexOf('\u001f');
    if (sep === -1) continue;
    const sha = trimmed.slice(0, sep).trim();
    const subject = trimmed.slice(sep + 1).trim();
    const pr = prNumberFromSubject(subject);
    const merge = isMergeCommit(sha);
    const files = changedFiles(sha);
    const verdict = classifyFiles(files, rule);
    entries.push({
      sha: sha.slice(0, 12),
      pr,
      merge,
      subject: cleanSubject(subject),
      files: files.length,
      critical: verdict.critical,
      reason: verdict.reason,
      evidence: verdict.evidence,
      date: git(['show', '-s', '--format=%cI', sha]).trim(),
    });
  }
  return { base, entries };
}

/** Накопление критических обновлений по дням — для обоснования порога. */
export function dailyCounts({ days = 14, ref = 'HEAD' } = {}) {
  const { entries } = collectMergedPrs({ sinceDays: days, limit: null, ref });
  const byDay = new Map();
  for (const e of entries) {
    const day = String(e.date ?? '').slice(0, 10);
    if (!day) continue;
    const bucket = byDay.get(day) ?? { day, total: 0, critical: 0 };
    bucket.total += 1;
    if (e.critical) bucket.critical += 1;
    byDay.set(day, bucket);
  }
  const rows = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  return rows.slice(-days);
}

function printReport(result) {
  const { base, entries } = result;
  const critical = entries.filter((e) => e.critical);
  console.log(`Отсчёт от: ${base ?? '(тега нет — вся история)'}`);
  console.log(`Слитых PR в отрезке: ${entries.length}; критических: ${critical.length}`);
  console.log('');
  for (const e of entries) {
    const mark = e.critical ? 'КРИТИЧНО' : 'обычно';
    const pr = e.pr ? `#${e.pr}` : 'без номера PR';
    console.log(`  [${mark}] ${pr} ${e.subject}`);
    console.log(`      ${e.reason} (${e.files} файл(ов), ${e.date.slice(0, 10)})`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const getFlag = (name) => args.includes(name);
  const getArg = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : (args[i + 1] ?? null);
  };

  if (getFlag('--help') || getFlag('-h')) {
    console.log(`Usage:
  node scripts/release/critical-updates.mjs               # отчёт по отрезку «прошлый релиз → HEAD»
  node scripts/release/critical-updates.mjs --json        # машинный вывод
  node scripts/release/critical-updates.mjs --since v3.151.0
  node scripts/release/critical-updates.mjs --last 20     # только последние 20 слитых PR
  node scripts/release/critical-updates.mjs --daily 14    # накопление по дням`);
    return;
  }

  const sinceArg = getArg('--since');
  const lastArg = getArg('--last');
  const dailyArg = getArg('--daily');

  if (dailyArg) {
    const rows = dailyCounts({ days: Number(dailyArg) });
    if (getFlag('--json')) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    console.log('Критические обновления по дням (все слитые PR / критические):');
    for (const r of rows) console.log(`  ${r.day}: ${r.total} / ${r.critical}`);
    const max = rows.reduce((m, r) => Math.max(m, r.critical), 0);
    const sum = rows.reduce((s, r) => s + r.critical, 0);
    console.log(`\nВсего за ${rows.length} дн.: ${sum}; худший день: ${max}`);
    return;
  }

  const result = collectMergedPrs({
    since: sinceArg === null ? undefined : sinceArg,
    limit: lastArg ? Number(lastArg) : null,
  });

  if (getFlag('--json')) {
    console.log(
      JSON.stringify(
        {
          base: result.base,
          total: result.entries.length,
          critical: result.entries.filter((e) => e.critical).length,
          entries: result.entries,
        },
        null,
        2,
      ),
    );
    return;
  }

  printReport(result);
}

if (isMain) {
  try {
    main();
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(1);
  }
}
