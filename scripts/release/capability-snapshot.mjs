#!/usr/bin/env node
/* eslint-disable no-console */
// Снимок возможностей программы и проверка инварианта «функциональность не убывает».
//
// Что считается «функцией» — по протоколу ночной смены (Мозг, NIGHT_MODE.md §4.1):
// всё, что заметно снаружи — маршруты и страницы, API-эндпоинты, форматы
// выгружаемых и принимаемых данных. Внутренний код и структура модулей —
// не функции.
//
// Снимок снимается с дерева репозитория, поэтому он машинный и не зависит от
// того, кто и как правил. Формат — как у ночного протокола (`{capabilities:[{id,proof}]}`),
// чтобы один и тот же файл понимал и `night_mode.py manifest-diff`, и этот скрипт.
//
//   node scripts/release/capability-snapshot.mjs --write docs/releases/capabilities-3.153.0.json
//   node scripts/release/capability-snapshot.mjs --diff docs/releases/capabilities-3.152.0.json docs/releases/capabilities-3.153.0.json
//   node scripts/release/capability-snapshot.mjs --print | head

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPolicy, REPO_ROOT } from './release-policy.mjs';

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

/**
 * Развернуть дерево указанного ref'а во временный каталог.
 * Нужен, чтобы снимок «до» снимался с ДЕЙСТВИТЕЛЬНОГО состояния прошлого
 * релиза (тега), а не с текущего дерева: иначе сравнение «до/после» вырождается
 * в сравнение дерева с самим собой.
 */
export function materializeRef(ref, root = REPO_ROOT) {
  const dir = mkdtempSync(join(tmpdir(), 'matricarmz-cap-'));
  const archive = join(dir, 'tree.tar');
  try {
    execFileSync('git', ['archive', '--format=tar', '-o', archive, ref], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('tar', ['-xf', archive, '-C', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`Не удалось развернуть дерево ${ref}: ${e.stderr ? String(e.stderr).trim() : e.message}`);
  }
  rmSync(archive, { force: true });
  return dir;
}

/** Каталоги, из которых собираются возможности. */
const SOURCES = {
  page: { root: 'electron-app/src/renderer/src/ui/pages', ext: ['.tsx'] },
  domain: { root: 'shared/src/domain', ext: ['.ts'] },
};

function walk(dir, out = []) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function isTestFile(file) {
  return /\.(test|spec)\.[tj]sx?$/.test(file);
}

/**
 * API-эндпоинты сервера: регистрация маршрутов в `backend-api/src`.
 * Ищем `.get('/path'`, `.post('/path'` и т.п. — путь обязан начинаться со слэша,
 * иначе это не маршрут (а, например, `map.get('key')`).
 */
export function collectRoutes(root = REPO_ROOT) {
  const dir = join(root, 'backend-api', 'src');
  const routes = new Map();
  const re = /\.\s*(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/g;
  for (const file of walk(dir)) {
    if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
    if (isTestFile(file)) continue;
    const text = readFileSync(file, 'utf8');
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      const method = m[1].toUpperCase();
      const path = m[2];
      if (!path.startsWith('/')) continue;
      const id = `route:${method} ${path}`;
      if (!routes.has(id)) routes.set(id, id);
    }
  }
  return [...routes.values()];
}

/** Страницы клиента и доменные модули (форматы и правила данных). */
export function collectStaticCapabilities(root = REPO_ROOT) {
  const out = [];
  for (const [kind, cfg] of Object.entries(SOURCES)) {
    const dir = join(root, cfg.root);
    for (const file of walk(dir)) {
      if (!cfg.ext.some((ext) => file.endsWith(ext))) continue;
      if (isTestFile(file)) continue;
      const rel = relative(root, file).split('\\').join('/');
      out.push(`${kind}:${rel}`);
    }
  }
  return out;
}

/**
 * Полный снимок возможностей (стабильный порядок — файл годен для сравнения).
 *
 * Формат совпадает с тем, который понимает ночной протокол Мозга
 * (`night_mode.py manifest-diff`): список `capabilities`, где элемент — строка-идентификатор
 * (доказательство само по себе — файл/маршрут в дереве, откуда снимок снят).
 */
export function buildSnapshot({ root = REPO_ROOT, version = null } = {}) {
  const capabilities = [...collectStaticCapabilities(root), ...collectRoutes(root)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    $comment:
      'Снимок возможностей программы. Сравнение снимков — инвариант «функциональность не убывает»: исчезновение capability означает снятую функцию (снимает только владелец). Формат совместим с night_mode.py manifest-diff.',
    version,
    generatedAt: new Date().toISOString(),
    count: capabilities.length,
    capabilities,
  };
}

/**
 * Сравнение снимков: насколько исчезло.
 *
 * `sanctioned` — множество id, снятых по решению владельца (реестр в политике).
 * Такие снятия отделяются от настоящей потери функции: они не блокируют релиз,
 * но обязаны быть записаны в реестре со ссылкой на решение.
 * @returns {{lost: string[], sanctioned: string[], added: string[]}}
 */
export function diffSnapshots(before, after, sanctioned = new Set()) {
  const ids = (snap) =>
    new Set(
      (snap?.capabilities ?? []).map((c) => (typeof c === 'string' ? c : c?.id)).filter(Boolean),
    );
  const beforeIds = ids(before);
  const afterIds = ids(after);
  const gone = [...beforeIds].filter((id) => !afterIds.has(id)).sort();
  const lost = gone.filter((id) => !sanctioned.has(id));
  const sanctionedGone = gone.filter((id) => sanctioned.has(id));
  const added = [...afterIds].filter((id) => !beforeIds.has(id)).sort();
  return { lost, sanctioned: sanctionedGone, added };
}

/** Реестр снятий по решению владельца (из политики). */
export function sanctionedRemovals(policy) {
  const list = policy?.invariant?.sanctionedRemovals ?? [];
  return new Map(list.map((entry) => [entry.id, entry]));
}

function main() {
  const args = process.argv.slice(2);
  const getArg = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? null : (args[i + 1] ?? null);
  };

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage:
  node scripts/release/capability-snapshot.mjs --write <file.json>        # снять снимок с текущего дерева
  node scripts/release/capability-snapshot.mjs --write <file.json> --ref <tag>
  node scripts/release/capability-snapshot.mjs --diff <before> <after>
  node scripts/release/capability-snapshot.mjs --print`);
    return;
  }

  const writeTo = getArg('--write');
  const refArg = getArg('--ref');
  const beforePath = getArg('--diff') ? getArg('--diff') : null;

  if (beforePath) {
    const afterPath = args[args.indexOf('--diff') + 2];
    if (!afterPath) {
      console.error('Нужен второй файл: --diff <before.json> <after.json>');
      process.exit(2);
    }
    const before = JSON.parse(readFileSync(beforePath, 'utf8'));
    const after = JSON.parse(readFileSync(afterPath, 'utf8'));
    const policy = loadPolicy();
    const sanctionedMap = sanctionedRemovals(policy);
    const { lost, sanctioned, added } = diffSnapshots(before, after, new Set(sanctionedMap.keys()));
    if (sanctioned.length > 0) {
      console.log(`Снято по решению владельца (не нарушение инварианта): ${sanctioned.length}`);
      for (const id of sanctioned) {
        const entry = sanctionedMap.get(id);
        console.log(`  ~ ${id}${entry?.reason ? ` — ${entry.reason}` : ''}`);
      }
    }
    if (lost.length > 0) {
      console.error(`Инвариант нарушен: исчезло возможностей — ${lost.length}:`);
      for (const id of lost) console.error(`  - ${id}`);
      console.error(`(добавлено новых: ${added.length})`);
      process.exit(1);
    }
    console.log(`Инвариант держится: потерянных возможностей нет (добавлено ${added.length})`);
    return;
  }

  const snapshot = buildSnapshot();
  if (writeTo) {
    let tmpDir = null;
    try {
      let snapshotToWrite = snapshot;
      if (refArg) {
        tmpDir = materializeRef(refArg);
        snapshotToWrite = buildSnapshot({ root: tmpDir, version: snapshotToWrite.version });
      }
      writeFileSync(writeTo, JSON.stringify(snapshotToWrite, null, 2) + '\n', 'utf8');
      console.log(
        `Снимок возможностей записан: ${writeTo} (${snapshotToWrite.count} возможностей${refArg ? `, ref ${refArg}` : ''})`,
      );
    } finally {
      if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    }
    return;
  }
  console.log(JSON.stringify(snapshot, null, 2));
}

if (isMain) {
  try {
    main();
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(1);
  }
}
